const http    = require('http');
const express = require('express');
const cors    = require('cors');
const { WebSocketServer } = require('ws');

const auth        = require('./auth');
const RoomManager = require('./room-manager');
const RateLimiter = require('./rate-limiter');
const { handleMessage } = require('./events');

const app    = express();
const server = http.createServer(app);
const wss    = new WebSocketServer({ server });
const rooms  = new RoomManager();
const limiter = new RateLimiter();

app.use(cors());
app.use(express.json());

// ── HTTP: Join page (the link the host shares) ────────────────────────────
app.get('/join/:roomId', (req, res) => {
  const { roomId } = req.params;
  res.send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Join SyncParty Room</title>
  <style>
    *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      background: #0f0f0f;
      color: #e0e0e0;
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
      padding: 24px;
    }
    .card {
      background: #181818;
      border: 1px solid #2a2a2a;
      border-radius: 12px;
      padding: 36px 32px;
      max-width: 480px;
      width: 100%;
      text-align: center;
    }
    .logo { font-size: 26px; font-weight: 800; color: #e50914; letter-spacing: 0.5px; margin-bottom: 8px; }
    .subtitle { color: #555; font-size: 14px; margin-bottom: 28px; }
    .invite-label { font-size: 11px; text-transform: uppercase; letter-spacing: 0.8px; color: #555; margin-bottom: 10px; }
    .code-box {
      background: #111;
      border: 1px solid #2e2e2e;
      border-radius: 8px;
      padding: 14px 16px;
      font-family: monospace;
      font-size: 12px;
      color: #999;
      word-break: break-all;
      margin-bottom: 16px;
      text-align: left;
    }
    .copy-btn {
      width: 100%;
      padding: 12px;
      background: #e50914;
      color: #fff;
      border: none;
      border-radius: 8px;
      font-size: 14px;
      font-weight: 600;
      cursor: pointer;
      margin-bottom: 24px;
      transition: background 0.15s;
    }
    .copy-btn:hover { background: #c00812; }
    .copy-btn.copied { background: #2e7d32; }
    .steps {
      text-align: left;
      background: #111;
      border: 1px solid #1e1e1e;
      border-radius: 8px;
      padding: 16px 20px;
    }
    .steps-title { font-size: 12px; color: #666; text-transform: uppercase; letter-spacing: 0.8px; margin-bottom: 12px; }
    .step { display: flex; gap: 12px; align-items: flex-start; margin-bottom: 10px; font-size: 13px; color: #aaa; }
    .step:last-child { margin-bottom: 0; }
    .step-num {
      background: #222;
      color: #e50914;
      font-weight: 700;
      font-size: 11px;
      width: 22px; height: 22px;
      border-radius: 50%;
      display: flex; align-items: center; justify-content: center;
      flex-shrink: 0;
    }
  </style>
</head>
<body>
  <div class="card">
    <div class="logo">SyncParty</div>
    <div class="subtitle">You've been invited to watch together</div>

    <div class="invite-label">Your invite link</div>
    <div class="code-box" id="full-link">Loading…</div>
    <button class="copy-btn" id="copy-btn">Copy invite link</button>

    <div class="steps">
      <div class="steps-title">How to join</div>
      <div class="step"><div class="step-num">1</div><span>Make sure the SyncParty extension is installed in Chrome</span></div>
      <div class="step"><div class="step-num">2</div><span>Open the streaming platform and navigate to the same title</span></div>
      <div class="step"><div class="step-num">3</div><span>Click the SyncParty extension icon → <strong>Join Room</strong></span></div>
      <div class="step"><div class="step-num">4</div><span>Paste the invite link above and enter your name</span></div>
    </div>
  </div>

  <script>
    const link = location.href;
    document.getElementById('full-link').textContent = link;

    const btn = document.getElementById('copy-btn');
    btn.addEventListener('click', () => {
      navigator.clipboard.writeText(link).then(() => {
        btn.textContent = 'Copied!';
        btn.classList.add('copied');
        setTimeout(() => {
          btn.textContent = 'Copy invite link';
          btn.classList.remove('copied');
        }, 2000);
      });
    });
  </script>
</body>
</html>`);
});

// ── HTTP: Create room ────────────────────────────────────────────────────
app.post('/rooms', async (req, res) => {
  try {
    const roomSecret     = auth.generateRoomSecret();
    const roomSecretHash = await auth.hashSecret(roomSecret);
    const roomId         = rooms.createRoom(roomSecretHash);
    res.json({ roomId, roomSecret });
  } catch (err) {
    console.error('create-room error:', err);
    res.status(500).json({ error: 'Failed to create room' });
  }
});

// ── HTTP: Health check ────────────────────────────────────────────────────
app.get('/health', (req, res) => {
  res.json({ ok: true, rooms: rooms._rooms.size });
});

// ── WebSocket ─────────────────────────────────────────────────────────────
wss.on('connection', (ws, req) => {
  ws._sessionId   = null;
  ws._roomId      = null;
  ws._displayName = null;

  ws.on('message', (data) => {
    handleMessage(ws, rooms, limiter, data.toString()).catch((err) => {
      console.error('handleMessage error:', err);
    });
  });

  ws.on('close', () => {
    if (!ws._sessionId || !ws._roomId) return;

    const displayName = ws._displayName;
    const result = rooms.removeMember(ws._roomId, ws._sessionId);
    limiter.purge(ws._sessionId);

    if (result?.newHostName) {
      rooms.broadcast(ws._roomId, {
        type: 'host-changed',
        newHostName: result.newHostName,
      });
    }

    rooms.broadcast(ws._roomId, {
      type: 'user-left',
      displayName,
    });
  });

  ws.on('error', (err) => {
    console.error(`WS error [${ws._sessionId ?? 'unauthenticated'}]:`, err.message);
  });
});

// ── Start ──────────────────────────────────────────────────────────────────
const PORT = process.env.PORT || 3001;
server.listen(PORT, () => {
  console.log(`SyncParty server listening on port ${PORT}`);
  if (process.env.NODE_ENV !== 'production') {
    console.log(`  HTTP: http://localhost:${PORT}`);
    console.log(`  WS:   ws://localhost:${PORT}`);
  }
});

// Graceful shutdown
process.on('SIGTERM', () => {
  rooms.destroy();
  server.close(() => process.exit(0));
});
