const $ = (id) => document.getElementById(id);

const pill = $("pill");
const home = $("home");
const game = $("game");

const btnCreate = $("btnCreate");
const btnJoin = $("btnJoin");
const joinCode = $("joinCode");

const roomCode = $("roomCode");
const btnCopy = $("btnCopy");
const btnLeave = $("btnLeave");

const hostOnly = $("hostOnly");
const btnNext = $("btnNext");
const btnReset = $("btnReset");
const manualCall = $("manualCall");
const btnManual = $("btnManual");

const lastCalled = $("lastCalled");
const calledGrid = $("calledGrid");

const bingoGrid = $("bingoGrid");
const autoMark = $("autoMark");
const btnNewCard = $("btnNewCard");
const btnCheck = $("btnCheck");
const result = $("result");

const toastEl = $("toast");
function toast(msg) {
  toastEl.textContent = msg;
  toastEl.style.display = "block";
  clearTimeout(window.__t);
  window.__t = setTimeout(() => toastEl.style.display = "none", 2200);
}

// --------------------
// WebSocket connection
// --------------------
let ws = null;

const RECONNECT_DELAY = 3000;
let isReconnecting = false;

function wsUrl() {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  return `${proto}://${location.host}/ws`;
}

function connectWS() {
  ws = new WebSocket(wsUrl());

  ws.onopen = () => {
    pill.textContent = "Connected";
    pill.className = ""; // Reset simple class
    toast("Connected");
    isReconnecting = false;

    // Auto-rejoin if we were in a room
    const lastCode = localStorage.getItem("bingo_last_room");
    if (lastCode) {
      console.log("Auto-rejoining room:", lastCode);
      const savedIsHost = localStorage.getItem("bingo_is_host") === "true";
      // Pre-set local state so we know role
      state.isHost = savedIsHost;
      send({ type: "join", code: lastCode });
    }
  };

  ws.onclose = () => {
    pill.textContent = "Disconnected (Retrying...)";
    // toast("Disconnected"); // Avoid spamming toasts
    ws = null;
    if (!isReconnecting) {
      isReconnecting = true;
      setTimeout(connectWS, RECONNECT_DELAY);
    } else {
      setTimeout(connectWS, RECONNECT_DELAY);
    }
  };

  ws.onerror = () => {
    // console.error("WS error");
    ws?.close();
  };

  ws.onmessage = (ev) => {
    let data;
    try { data = JSON.parse(ev.data); } catch { return; }

    if (data.type === "toast") return toast(data.msg ?? "OK");
    if (data.type === "error") {
      // If we tried to auto-rejoin a non-existent room, clear storage
      if (data.error && data.error.includes("not found")) {
        const lastCode = localStorage.getItem("bingo_last_room");
        if (lastCode) {
          // only clear if we are in the 'auto-rejoin' phase (game not visible yet?)
          // or just always clear if the room is invalid.
          localStorage.removeItem("bingo_last_room");
          localStorage.removeItem("bingo_is_host");
          leaveGame(); // Ensure UI is reset
        }
      }
      return toast(data.error ?? "Error");
    }

    if (data.type === "winner") {
      showWinner();
      return;
    }

    if (data.type === "created") {
      state.isHost = true;
      enterGame({ code: data.code, isHost: true });
      return;
    }

    if (data.type === "joined") {
      // If we auto-rejoined as host, we want to KEEP isHost=true.
      // If we joined manually as player, isHost is false.
      // logic: if state.isHost is ALREADY true (because set in onopen or create), keep it.
      // BUT if the server message implies a role? No, server just says 'joined'.
      // So relying on local state set before 'send' is correct.
      // However, the original code forced isHost: false here.
      // We should respect the current intentional state.

      enterGame({ code: data.code, isHost: state.isHost });
      return;
    }

    if (data.type === "state") {
      // ensure we are in the game screen
      enterGame({ code: data.code, isHost: state.isHost });

      const newLastCalled = data.lastCalled ?? null;
      // Animate only if it's a new number and not the initial load or a rejoin
      // If we rejoin, state.lastCalled is null initially.
      // We probably don't want to animate the WHOLE history, just the last one if it CHANGED from what we knew?
      // But on refresh, we forgot what we knew.
      // So acceptable to not animate on first sync, or animate 1 number if we want validation.
      // Let's stick to: animate if not first load? 
      // Actually, on refresh 'state.lastCalled' is null. 'newLastCalled' is X.
      // The original logic: const isFirstLoad = !state.code;
      // But now we call enterGame BEFORE this block, so state.code IS set.

      // We can check if `calledGrid` is empty? No.
      // Let's trust the logic: existing logic checked `!state.code`.
      // Since we call `enterGame` above, `state.code` is set. So `isFirstLoad` accounts as FALSE?
      // Wait. `enterGame` sets `state.code`.
      // So we need a flag to know if this is the initial hydration of state.

      // Let's just compare logic.
      // If we just refreshed, we want to see the board.
      // We don't necessarily need to animate the last number again if it was called 10 mins ago.
      // So no animation on first sync is fine.

      const shouldAnimate = state.lastCalled !== null && newLastCalled !== state.lastCalled && newLastCalled !== null;

      state.called = Array.isArray(data.called) ? data.called : [];
      state.lastCalled = newLastCalled;

      if (shouldAnimate) {
        animateRoll(newLastCalled, () => {
          renderCalled();
          applyAutoMark();
        });
      } else {
        if (rollInterval) clearInterval(rollInterval);
        lastCalled.textContent = state.lastCalled ?? "—";
        lastCalled.classList.remove("pop", "rolling");
        renderCalled();
        applyAutoMark();
      }
      return;
    }
  };
}

connectWS();

function send(obj) {
  if (!ws || ws.readyState !== WebSocket.OPEN) {
    // If we are reconnecting, we might want to queue? 
    // For now, just toast. User can click again.
    toast("Connecting...");
    return;
  }
  ws.send(JSON.stringify(obj));
}

// --------------------
// Bingo card
// --------------------
let state = {
  code: null,
  isHost: false,
  called: [],

  lastCalled: null,
  cardCount: 0,
};

function randInt(min, max) {
  const u = crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32;
  return Math.floor(u * (max - min + 1)) + min;
}
function sampleUnique(start, end, count) {
  const pool = [];
  for (let i = start; i <= end; i++) pool.push(i);
  const out = [];
  while (out.length < count) {
    const idx = randInt(0, pool.length - 1);
    out.push(pool.splice(idx, 1)[0]);
  }
  return out;
}
function makeCard() {
  const B = sampleUnique(1, 15, 5);
  const I = sampleUnique(16, 30, 5);
  const N = sampleUnique(31, 45, 5);
  const G = sampleUnique(46, 60, 5);
  const O = sampleUnique(61, 75, 5);
  const grid = [];
  for (let r = 0; r < 5; r++) grid[r] = [B[r], I[r], N[r], G[r], O[r]];
  grid[2][2] = "FREE";
  return grid;
}
function key(kind) { return `offlineBingoWS:${kind}:${state.code}`; }

let card = null;
let marks = null;

function updateNewCardBtn() {
  const limit = 3;
  const used = state.cardCount || 1;
  const remaining = limit - used;

  if (remaining <= 0) {
    btnNewCard.textContent = "New card (0 left)";
    btnNewCard.style.opacity = "0.5";
    btnNewCard.disabled = true;
  } else {
    btnNewCard.textContent = `New card (${remaining} left)`;
    btnNewCard.style.opacity = "1";
    btnNewCard.disabled = false;
  }
}

function loadOrCreate() {
  const c = localStorage.getItem(key("card"));
  const m = localStorage.getItem(key("marks"));
  const count = localStorage.getItem(key("cardCount"));

  if (count) {
    state.cardCount = parseInt(count, 10);
  } else {
    // If no count stored but card exists, treat as 1 (initial). If fresh, 1.
    state.cardCount = 1;
    localStorage.setItem(key("cardCount"), "1");
  }

  card = c ? JSON.parse(c) : makeCard();
  marks = m ? JSON.parse(m) : Array.from({ length: 5 }, () => Array(5).fill(false));
  if (!m) marks[2][2] = true;

  localStorage.setItem(key("card"), JSON.stringify(card));
  localStorage.setItem(key("marks"), JSON.stringify(marks));

  updateNewCardBtn();
}

function saveMarks() {
  localStorage.setItem(key("marks"), JSON.stringify(marks));
}

let rollInterval = null;
function animateRoll(target, callback) {
  if (rollInterval) clearInterval(rollInterval);
  lastCalled.classList.remove("pop");
  lastCalled.classList.add("rolling");

  let count = 0;
  // Run animation for longer (approx 1.2s)
  rollInterval = setInterval(() => {
    // Show random number 1-75
    lastCalled.textContent = Math.floor(Math.random() * 75) + 1;
    count++;
    if (count > 20) {
      clearInterval(rollInterval);
      rollInterval = null;
      lastCalled.textContent = target;
      lastCalled.classList.remove("rolling");
      // Force reflow
      void lastCalled.offsetWidth;
      lastCalled.classList.add("pop");
      if (callback) callback();
    }
  }, 60);
}

function showWinner() {
  const div = document.createElement("div");
  div.className = "winner-overlay";
  div.innerHTML = `
    <div class="winner-text">BINGO!</div>
    <div class="winner-sub">Someone cleared their board!</div>
    <button class="btn ghost" style="margin-top:20px; color:#fff; border-color:#fff;">Dismiss</button>
  `;
  document.body.appendChild(div);
  const btn = div.querySelector("button");
  btn.onclick = () => div.remove();
  // Auto remove after 10s
  setTimeout(() => div.remove(), 10000);
}

function renderCalled() {
  calledGrid.innerHTML = "";
  for (let i = 1; i <= 75; i++) {
    const d = document.createElement("div");
    d.className = "n" + (state.called.includes(i) ? " called" : "") + (state.lastCalled === i ? " last" : "");
    d.textContent = i;
    calledGrid.appendChild(d);
  }
}

function renderCard() {
  bingoGrid.innerHTML = "";
  for (let r = 0; r < 5; r++) {
    for (let c = 0; c < 5; c++) {
      const v = card[r][c];
      const cell = document.createElement("div");
      cell.className = "cell" + (marks[r][c] ? " marked" : "") + (v === "FREE" ? " free" : "");
      cell.textContent = v;
      cell.addEventListener("click", () => {
        marks[r][c] = !marks[r][c];
        if (r === 2 && c === 2) marks[r][c] = true;
        saveMarks();
        renderCard();
      });
      bingoGrid.appendChild(cell);
    }
  }
}

function applyAutoMark() {
  if (!autoMark.checked) return;
  let changed = false;
  for (let r = 0; r < 5; r++) {
    for (let c = 0; c < 5; c++) {
      const v = card[r][c];
      if (typeof v === "number" && state.called.includes(v) && !marks[r][c]) {
        marks[r][c] = true;
        changed = true;
      }
    }
  }
  if (changed) {
    saveMarks();
    renderCard();
  }
}

function hasBingo() {
  const m = marks;
  for (let r = 0; r < 5; r++) if (m[r].every(Boolean)) return true;
  for (let c = 0; c < 5; c++) {
    let ok = true;
    for (let r = 0; r < 5; r++) ok = ok && m[r][c];
    if (ok) return true;
  }
  if ([0, 1, 2, 3, 4].every(i => m[i][i])) return true;
  if ([0, 1, 2, 3, 4].every(i => m[i][4 - i])) return true;
  return false;
}

function enterGame({ code, isHost }) {
  state.code = code;
  state.isHost = isHost;

  // Persist session
  localStorage.setItem("bingo_last_room", code);
  localStorage.setItem("bingo_is_host", isHost);

  roomCode.textContent = code;

  home.style.display = "none";
  game.style.display = "flex";
  hostOnly.style.display = isHost ? "block" : "none";

  loadOrCreate();
  renderCard();
  renderCalled();

  pill.textContent = isHost ? "Connected (Host)" : "Connected (Player)";
  pill.style.background = "rgba(34,197,94,.18)";
  pill.style.border = "1px solid rgba(34,197,94,.5)";
}

function leaveGame() {
  localStorage.removeItem("bingo_last_room");
  localStorage.removeItem("bingo_is_host");

  state = { code: null, isHost: false, called: [], lastCalled: null };
  home.style.display = "block";
  game.style.display = "none";
  pill.textContent = "Disconnected";
  pill.style.background = "rgba(255,255,255,.06)";
  pill.style.border = "1px solid rgba(255,255,255,.10)";
  result.textContent = "";
}

// --------------------
// Buttons
// --------------------
btnCreate.addEventListener("click", () => {
  state.isHost = true;
  send({ type: "create" });
});

btnJoin.addEventListener("click", () => {
  const code = (joinCode.value || "").trim();
  if (!/^\d{6}$/.test(code)) return toast("Enter a 6-digit code");
  state.isHost = false;
  enterGame({ code, isHost: false });
  send({ type: "join", code });
});

btnCopy.addEventListener("click", async () => {
  await navigator.clipboard.writeText(state.code);
  toast("Copied code");
});

btnLeave.addEventListener("click", () => {
  leaveGame();
});

btnNext.addEventListener("click", () => {
  send({ type: "call_next" });
  // Optimistic feedback: visually indicate rolling immediately
  lastCalled.classList.remove("pop");
  lastCalled.classList.add("rolling");
  lastCalled.textContent = "••";
});

btnReset.addEventListener("click", () => {
  send({ type: "reset" });
});

btnManual.addEventListener("click", () => {
  send({ type: "call_number", number: manualCall.value });
});

btnNewCard.addEventListener("click", () => {
  if (!state.code) return;

  if (state.cardCount >= 3) {
    toast("Limit reached (max 3 cards)");
    return;
  }

  card = makeCard();
  marks = Array.from({ length: 5 }, () => Array(5).fill(false));
  marks[2][2] = true;

  state.cardCount++;
  localStorage.setItem(key("cardCount"), state.cardCount);
  localStorage.setItem(key("card"), JSON.stringify(card));
  localStorage.setItem(key("marks"), JSON.stringify(marks));

  renderCard();
  applyAutoMark();
  updateNewCardBtn();
  toast("New card created");
});

btnCheck.addEventListener("click", () => {
  const ok = hasBingo();
  if (ok) {
    send({ type: "win_bingo" });
    toast("Checking BINGO...");
  } else {
    toast("Not yet — keep going 🙂");
  }
});

autoMark.addEventListener("change", () => applyAutoMark());
