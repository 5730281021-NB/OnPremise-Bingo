Offline Bingo (Host + Join) — Plain WebSocket (no Socket.IO)

This version avoids Socket.IO/Engine.IO version issues entirely.
It uses built-in browser WebSocket + aiohttp.

1) Install dependencies
   python -m venv .venv
   Windows: .venv\Scripts\activate
   macOS/Linux: source .venv/bin/activate
   python -m pip install -r requirements.txt

2) Start server
   python app.py

3) Open in browser
   - On the host computer: http://127.0.0.1:5000
   - On phones: http://<HOST_LAN_IP>:5000

Find HOST_LAN_IP:
   Windows: ipconfig  -> IPv4 Address (e.g., 192.168.1.20)
   macOS/Linux: ifconfig / ip a

If phones can't access:
   - Allow Python through Windows Firewall on Private networks
   - Ensure phones and host are on the same LAN/hotspot
