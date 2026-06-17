// Sliding-window rate limiter keyed by (sessionId, eventType).
class RateLimiter {
  constructor() {
    this._windows = new Map(); // key → timestamp[]
  }

  // Returns true if the event is allowed, false if rate-limited.
  allow(sessionId, type, limit, windowMs) {
    const key = `${sessionId}:${type}`;
    const now = Date.now();

    if (!this._windows.has(key)) this._windows.set(key, []);
    const ts = this._windows.get(key);

    // Drop timestamps outside the window
    while (ts.length > 0 && ts[0] < now - windowMs) ts.shift();

    if (ts.length >= limit) return false;

    ts.push(now);
    return true;
  }

  // Clean up all entries for a session on disconnect
  purge(sessionId) {
    for (const key of this._windows.keys()) {
      if (key.startsWith(`${sessionId}:`)) this._windows.delete(key);
    }
  }
}

module.exports = RateLimiter;
