/**
 * Strictly memory-bounded fixed-window rate limiter.
 * Caps the tracked-client Map at `maxClients` (LRU eviction + expired sweep)
 * so high-cardinality enumeration traffic can never exhaust Node.js memory.
 */
function createRateLimiter({
  windowMs = Number.parseInt(process.env.RATE_LIMIT_WINDOW_MS, 10) || 60000,
  maxRequests = Number.parseInt(process.env.RATE_LIMIT_MAX_REQUESTS, 10) || 120,
  maxClients = Number.parseInt(process.env.RATE_LIMIT_MAX_CLIENTS, 10) || 10000,
} = {}) {
  const clients = new Map();

  function evictIfNeeded(now) {
    if (clients.size < maxClients) {
      return;
    }

    // Evict expired windows first before falling back to oldest entry.
    for (const [key, entry] of clients) {
      if (entry.resetAt <= now) {
        clients.delete(key);
      }
      if (clients.size < maxClients) {
        return;
      }
    }

    const oldestKey = clients.keys().next().value;
    if (oldestKey !== undefined) {
      clients.delete(oldestKey);
    }
  }

  function middleware(req, res, next) {
    const clientKey = req.ip || req.socket?.remoteAddress || 'unknown';
    const now = Date.now();

    let entry = clients.get(clientKey);
    if (!entry || entry.resetAt <= now) {
      if (!entry) {
        evictIfNeeded(now);
      }
      entry = { count: 1, resetAt: now + windowMs };
    } else {
      entry.count += 1;
    }

    // Refresh insertion order for LRU eviction.
    clients.delete(clientKey);
    clients.set(clientKey, entry);

    const remaining = Math.max(0, maxRequests - entry.count);
    res.setHeader('X-RateLimit-Limit', String(maxRequests));
    res.setHeader('X-RateLimit-Remaining', String(remaining));
    res.setHeader('X-RateLimit-Reset', String(Math.ceil(entry.resetAt / 1000)));

    if (entry.count > maxRequests) {
      return res.status(429).json({
        error: 'RATE_LIMIT_EXCEEDED',
        message: 'Too many requests, please try again shortly',
      });
    }

    return next();
  }

  middleware._clients = clients;
  return middleware;
}

module.exports = {
  createRateLimiter,
};
