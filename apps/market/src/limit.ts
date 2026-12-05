import type express from "express";

/** Fixed-window per-IP limit, in memory. */
// ponytail: one process only; use a shared store (or express-rate-limit with Redis) if the market runs more than one instance.
export function perIp(max: number, windowMs: number, message = "Too many requests. Try again later."): express.RequestHandler {
  const hits = new Map<string, { n: number; until: number }>();
  return (req, res, next) => {
    const now = Date.now();
    if (hits.size > 50_000) for (const [k, v] of hits) if (v.until <= now) hits.delete(k);
    const key = req.ip ?? "unknown";
    const h = hits.get(key);
    if (!h || h.until <= now) hits.set(key, { n: 1, until: now + windowMs });
    else if (++h.n > max) { res.status(429).set("Retry-After", String(Math.ceil((h.until - now) / 1000))).json({ error: message }); return; }
    next();
  };
}
