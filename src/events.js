const auth = require('./auth');

// Allowed sync-state actions
const SYNC_ACTIONS = new Set(['play', 'pause', 'seek', 'rate-change', 'buffer-start', 'buffer-end']);

// Strip non-printable ASCII / control characters from chat text
function sanitize(text) {
  return String(text)
    .slice(0, 400)
    .replace(/[\x00-\x1F\x7F]/g, '');
}

async function handleMessage(ws, rooms, limiter, rawData) {
  let msg;
  try { msg = JSON.parse(rawData); } catch { return; }

  const { type } = msg;

  // ── JOIN ─────────────────────────────────────────────────────────────
  if (type === 'join') {
    const { roomId, roomSecret, displayName } = msg;

    if (!roomId || !roomSecret || !displayName) {
      return ws.close(4000, 'Missing required fields');
    }

    const room = rooms.getRoom(roomId);
    if (!room) return ws.close(4004, 'Room not found');

    const valid = await auth.verifySecret(roomSecret, room.roomSecretHash);
    if (!valid) return ws.close(4001, 'Invalid room secret');

    const sessionId = auth.generateSessionId();
    ws._sessionId   = sessionId;
    ws._roomId      = roomId;
    ws._displayName = String(displayName).trim().slice(0, 30) || 'Guest';

    const { isHost } = rooms.addMember(roomId, sessionId, ws._displayName, ws);

    const members = [...room.members.values()].map((m) => ({
      displayName: m.displayName,
      isHost: m.sessionId === room.hostSessionId,
    }));

    ws.send(JSON.stringify({
      type: 'welcome',
      sessionId,
      isHost,
      members,
      lastSyncState: room.lastSyncState,
    }));

    rooms.broadcast(roomId, { type: 'user-joined', displayName: ws._displayName }, sessionId);
    return;
  }

  // All messages after this point require an authenticated session
  if (!ws._sessionId) return ws.close(4001, 'Not authenticated');

  const room = rooms.getRoom(ws._roomId);
  if (!room) return ws.close(4004, 'Room not found');

  // ── SYNC STATE ────────────────────────────────────────────────────────
  if (type === 'sync-state') {
    if (ws._sessionId !== room.hostSessionId) {
      ws.send(JSON.stringify({ type: 'error', code: 'NOT_HOST' }));
      return;
    }

    if (!limiter.allow(ws._sessionId, 'sync', 10, 1000)) return; // silently drop

    const action = SYNC_ACTIONS.has(msg.action) ? msg.action : null;
    if (!action) return;

    const event = {
      type: 'sync-state',
      eventId: msg.eventId,
      action,
      currentTime:   Number(msg.currentTime)   || 0,
      remainingTime: Number(msg.remainingTime)  || 0,
      duration:      Number(msg.duration)       || 0,
      playbackRate:  Number(msg.playbackRate)   || 1,
      paused:        Boolean(msg.paused),
      clientTimestamp: Number(msg.clientTimestamp) || 0,
      serverTimestamp: Date.now(),
    };

    room.lastSyncState = event;
    room.lastActivity  = Date.now();

    rooms.broadcast(ws._roomId, event, ws._sessionId);
    return;
  }

  // ── CHAT ──────────────────────────────────────────────────────────────
  if (type === 'chat') {
    const member = room.members.get(ws._sessionId);
    if (!member || member.isMuted) return;

    if (!limiter.allow(ws._sessionId, 'chat', 5, 10000)) return;

    const text = sanitize(msg.text ?? '').trim();
    if (!text) return;

    rooms.broadcast(ws._roomId, {
      type: 'chat',
      displayName: ws._displayName,
      text,
      serverTimestamp: Date.now(),
    });
    return;
  }

  // ── PING / HEARTBEAT ──────────────────────────────────────────────────
  if (type === 'ping') {
    ws.send(JSON.stringify({ type: 'pong' }));
    room.lastActivity = Date.now();
    return;
  }

  // ── CONTENT FINGERPRINT ───────────────────────────────────────────────
  if (type === 'content-fingerprint') {
    const { platform, contentId, duration } = msg;

    if (!room.contentFingerprint) {
      room.contentFingerprint = { platform, contentId, duration };
      ws.send(JSON.stringify({ type: 'fingerprint-ok' }));
      return;
    }

    const fp = room.contentFingerprint;

    if (fp.platform !== platform) {
      ws.send(JSON.stringify({
        type: 'fingerprint-error',
        reason: 'Platform mismatch — everyone must be on the same streaming service.',
      }));
      return;
    }

    if (fp.contentId !== contentId) {
      ws.send(JSON.stringify({
        type: 'fingerprint-warn',
        reason: 'Content ID differs — make sure everyone is watching the same title.',
      }));
      return;
    }

    const durationDiff = Math.abs((fp.duration || 0) - (Number(duration) || 0));
    if (durationDiff > 120) {
      ws.send(JSON.stringify({
        type: 'fingerprint-warn',
        reason: 'Different version/cut detected (duration mismatch). Sync may be slightly off.',
      }));
      return;
    }

    ws.send(JSON.stringify({ type: 'fingerprint-ok' }));
    return;
  }

  // ── MUTE USER (host only) ─────────────────────────────────────────────
  if (type === 'mute-user') {
    if (ws._sessionId !== room.hostSessionId) return;
    const target = room.members.get(msg.targetSessionId);
    if (target) {
      target.isMuted = true;
      ws.send(JSON.stringify({ type: 'user-muted', displayName: target.displayName }));
    }
    return;
  }

  // ── LEAVE ─────────────────────────────────────────────────────────────
  if (type === 'leave') {
    ws.close(1000, 'User left');
  }
}

module.exports = { handleMessage };
