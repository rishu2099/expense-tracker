/**
 * Lightweight, dependency-free in-memory rate limiter for Express routes.
 * Supports per-IP and IP+authenticated-user keying with standard RateLimit headers.
 */
const DEFAULT_MAX_STORE_ENTRIES = 10_000;

const normalizeClientIp = (req) => {
  const raw = req.ip || req.socket?.remoteAddress || "unknown";
  return String(raw).replace(/^::ffff:/, "");
};

const createRateLimiter = ({
  windowMs = 15 * 60 * 1000,
  max = 100,
  message = "Too many requests. Please try again later.",
  keyGenerator = null,
  skip = null,
} = {}) => {
  const store = new Map();
  let lastSweepAt = Date.now();

  const sweepExpired = (now) => {
    if (now - lastSweepAt < windowMs && store.size < DEFAULT_MAX_STORE_ENTRIES) {
      return;
    }
    lastSweepAt = now;
    for (const [key, entry] of store.entries()) {
      if (entry.resetAt <= now) {
        store.delete(key);
      }
    }
    // Bound memory growth under key churn by trimming oldest buckets
    if (store.size >= DEFAULT_MAX_STORE_ENTRIES) {
      const overflow = store.size - DEFAULT_MAX_STORE_ENTRIES + 1;
      let removed = 0;
      for (const key of store.keys()) {
        store.delete(key);
        removed += 1;
        if (removed >= overflow) break;
      }
    }
  };

  const middleware = (req, res, next) => {
    if (typeof skip === "function" && skip(req)) {
      return next();
    }

    const now = Date.now();
    sweepExpired(now);

    const key =
      typeof keyGenerator === "function"
        ? String(keyGenerator(req) || normalizeClientIp(req))
        : normalizeClientIp(req);

    let bucket = store.get(key);
    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + windowMs };
      store.set(key, bucket);
    }

    bucket.count += 1;
    const remaining = Math.max(0, max - bucket.count);
    const retryAfterSeconds = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));

    res.setHeader("RateLimit-Limit", String(max));
    res.setHeader("RateLimit-Remaining", String(remaining));
    res.setHeader("RateLimit-Reset", String(retryAfterSeconds));

    if (bucket.count > max) {
      res.setHeader("Retry-After", String(retryAfterSeconds));
      return res.status(429).json({ message });
    }

    return next();
  };

  middleware._clearForTest = () => {
    store.clear();
  };

  return middleware;
};

const ipAndUserKeyGenerator = (req) => {
  const ip = normalizeClientIp(req);
  const userId = req.user?._id || req.user?.id;
  return userId ? `u:${String(userId)}|ip:${ip}` : `ip:${ip}`;
};

module.exports = {
  createRateLimiter,
  normalizeClientIp,
  ipAndUserKeyGenerator,
};
