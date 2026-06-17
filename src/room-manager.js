const EMPTY_ROOM_TTL  = 5  * 60 * 1000;  // 5 min
const ACTIVE_ROOM_TTL = 4  * 60 * 60 * 1000; // 4 hours
const CLEANUP_INTERVAL = 60 * 1000; // 1 min

class RoomManager {
  constructor() {
    this._rooms = new Map(); // roomId → room
    this._interval = setInterval(() => this._cleanup(), CLEANUP_INTERVAL);
  }

  // Returns { roomId }
  createRoom(roomSecretHash) {
    const { generateRoomId } = require('./auth');
    const roomId = generateRoomId();
    this._rooms.set(roomId, {
      roomId,
      roomSecretHash,
      hostSessionId: null,
      members: new Map(),           // sessionId → member
      lastSyncState: null,
      contentFingerprint: null,
      createdAt: Date.now(),
      lastActivity: Date.now(),
    });
    return roomId;
  }

  getRoom(roomId) {
    return this._rooms.get(roomId) ?? null;
  }

  // Returns { isHost } or null if room not found
  addMember(roomId, sessionId, displayName, ws) {
    const room = this._rooms.get(roomId);
    if (!room) return null;

    const isFirstMember = room.members.size === 0;
    room.members.set(sessionId, {
      sessionId,
      displayName,
      ws,
      joinedAt: Date.now(),
      isMuted: false,
    });

    if (isFirstMember) room.hostSessionId = sessionId;
    room.lastActivity = Date.now();
    return { isHost: isFirstMember };
  }

  // Returns { newHostName } if host re-elected, or null
  removeMember(roomId, sessionId) {
    const room = this._rooms.get(roomId);
    if (!room) return null;

    room.members.delete(sessionId);
    room.lastActivity = Date.now();

    if (room.hostSessionId !== sessionId || room.members.size === 0) return null;

    // Elect next host by join order
    const next = [...room.members.values()].sort((a, b) => a.joinedAt - b.joinedAt)[0];
    room.hostSessionId = next.sessionId;
    return { newHostName: next.displayName };
  }

  broadcast(roomId, payload, excludeSessionId = null) {
    const room = this._rooms.get(roomId);
    if (!room) return;
    const data = JSON.stringify(payload);
    for (const [sid, member] of room.members) {
      if (sid === excludeSessionId) continue;
      if (member.ws.readyState === 1 /* OPEN */) member.ws.send(data);
    }
  }

  send(roomId, sessionId, payload) {
    const room = this._rooms.get(roomId);
    const member = room?.members.get(sessionId);
    if (member?.ws.readyState === 1) member.ws.send(JSON.stringify(payload));
  }

  memberCount(roomId) {
    return this._rooms.get(roomId)?.members.size ?? 0;
  }

  // --- TTL cleanup ---

  _cleanup() {
    const now = Date.now();
    for (const [roomId, room] of this._rooms) {
      // Remove members with closed connections
      for (const [sid, member] of room.members) {
        if (member.ws.readyState > 1 /* CLOSING or CLOSED */) room.members.delete(sid);
      }

      const empty = room.members.size === 0;
      const age = now - room.lastActivity;

      if ((empty && age > EMPTY_ROOM_TTL) || age > ACTIVE_ROOM_TTL) {
        for (const m of room.members.values()) {
          if (m.ws.readyState === 1) m.ws.close(1000, 'Room expired');
        }
        this._rooms.delete(roomId);
      }
    }
  }

  destroy() {
    clearInterval(this._interval);
  }
}

module.exports = RoomManager;
