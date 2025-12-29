from __future__ import annotations

import asyncio
import json
import random
import time
import os
from dataclasses import dataclass, field
from typing import Dict, List, Optional, Set

from aiohttp import web, WSMsgType

# ----------------------------
# In-memory room state (offline)
# ----------------------------

@dataclass
class RoomState:
    called: List[int] = field(default_factory=list)
    last_called: Optional[int] = None
    created_at: float = field(default_factory=time.time)
    sockets: Set[web.WebSocketResponse] = field(default_factory=set)


rooms: Dict[str, RoomState] = {}
DB_FILE = "bingo_state.json"

def save_state():
    # Keep only the latest 20 rooms to prevent unlimited growth
    MAX_ROOMS = 20
    if len(rooms) > MAX_ROOMS:
        # Sort by creation time (oldest first)
        sorted_by_age = sorted(rooms.items(), key=lambda x: x[1].created_at)
        to_remove = len(rooms) - MAX_ROOMS
        for i in range(to_remove):
            code_del = sorted_by_age[i][0]
            del rooms[code_del]

    data = {}
    for code, st in rooms.items():
        data[code] = {
            "called": st.called,
            "last_called": st.last_called,
            "created_at": st.created_at
        }
    try:
        with open(DB_FILE, "w") as f:
            json.dump(data, f)
    except Exception as e:
        print(f"Error saving state: {e}")

def load_state():
    if not os.path.exists(DB_FILE):
        return
    try:
        with open(DB_FILE, "r") as f:
            data = json.load(f)
            for code, raw in data.items():
                rooms[code] = RoomState(
                    called=raw.get("called", []),
                    last_called=raw.get("last_called"),
                    created_at=raw.get("created_at", time.time())
                )
    except Exception as e:
        print(f"Error loading state: {e}")

load_state()


def gen_room_code() -> str:
    for _ in range(50):
        code = f"{random.randint(0, 999999):06d}"
        if code not in rooms:
            return code
    return str(int(time.time()))[-6:]


def payload(code: str) -> dict:
    st = rooms.get(code)
    if not st:
        return {"type": "error", "error": "Room not found"}
    return {
        "type": "state",
        "code": code,
        "called": st.called,
        "lastCalled": st.last_called,
    }


async def broadcast(code: str, msg: dict) -> None:
    st = rooms.get(code)
    if not st:
        return
    dead = []
    for ws in list(st.sockets):
        try:
            await ws.send_str(json.dumps(msg))
        except Exception:
            dead.append(ws)
    for ws in dead:
        st.sockets.discard(ws)


# ----------------------------
# HTTP handlers
# ----------------------------

async def index(request: web.Request) -> web.Response:
    return web.FileResponse(path=request.app["BASE_DIR"] / "static" / "index.html")


async def static_file(request: web.Request) -> web.Response:
    # served via app.router.add_static; kept for clarity
    raise web.HTTPNotFound()


# ----------------------------
# WebSocket handler
# ----------------------------

async def ws_handler(request: web.Request) -> web.WebSocketResponse:
    ws = web.WebSocketResponse(heartbeat=25)
    await ws.prepare(request)

    current_room: Optional[str] = None

    async def send(obj: dict):
        await ws.send_str(json.dumps(obj))

    try:
        async for msg in ws:
            if msg.type != WSMsgType.TEXT:
                continue

            try:
                data = json.loads(msg.data)
            except Exception:
                await send({"type": "error", "error": "Bad JSON"})
                continue

            mtype = data.get("type")

            # Create a room
            if mtype == "create":
                code = gen_room_code()
                rooms[code] = RoomState()
                save_state()
                current_room = code
                rooms[code].sockets.add(ws)
                await send({"type": "created", "code": code})
                await send(payload(code))
                continue

            # Join a room
            if mtype == "join":
                code = str(data.get("code", "")).strip()
                if not code or code not in rooms:
                    await send({"type": "error", "error": "Room not found. Check the code."})
                    continue

                # leave old
                if current_room and current_room in rooms:
                    rooms[current_room].sockets.discard(ws)

                current_room = code
                rooms[code].sockets.add(ws)
                await send({"type": "joined", "code": code})
                await send(payload(code))
                continue

            # Host actions require being in a room
            if not current_room or current_room not in rooms:
                await send({"type": "error", "error": "Join a room first"})
                continue

            st = rooms[current_room]

            if mtype == "call_next":
                remaining = [n for n in range(1, 76) if n not in st.called]
                if not remaining:
                    await send({"type": "toast", "msg": "All numbers already called."})
                    continue
                n = random.choice(remaining)
                st.called.append(n)
                st.last_called = n
                save_state()
                await broadcast(current_room, payload(current_room))
                continue

            if mtype == "call_number":
                try:
                    n = int(data.get("number"))
                except Exception:
                    await send({"type": "toast", "msg": "Enter a number 1–75."})
                    continue
                if n < 1 or n > 75:
                    await send({"type": "toast", "msg": "Enter a number 1–75."})
                    continue
                if n in st.called:
                    await send({"type": "toast", "msg": "That number was already called."})
                    continue
                st.called.append(n)
                st.last_called = n
                save_state()
                await broadcast(current_room, payload(current_room))
                continue

            if mtype == "reset":
                st.called = []
                st.last_called = None
                save_state()
                await broadcast(current_room, payload(current_room))
                await broadcast(current_room, {"type": "toast", "msg": "Room reset"})
                continue

            if mtype == "win_bingo":
                await broadcast(current_room, {"type": "winner"})
                continue

            await send({"type": "error", "error": f"Unknown message type: {mtype}"})

    finally:
        if current_room and current_room in rooms:
            rooms[current_room].sockets.discard(ws)

    return ws


def make_app() -> web.Application:
    app = web.Application()
    app["BASE_DIR"] = __import__("pathlib").Path(__file__).resolve().parent
    app.router.add_get("/", index)
    app.router.add_get("/ws", ws_handler)

    # Cache-bust friendly: disable aggressive caching for static
    static_path = app["BASE_DIR"] / "static"
    app.router.add_static("/static/", static_path, show_index=False)

    return app


if __name__ == "__main__":
    # Run on LAN so phones can open it
    # If Windows Firewall asks: Allow access on Private networks
    port = int(os.environ.get("PORT", "5000"))
    web.run_app(make_app(), host="0.0.0.0", port=port)
