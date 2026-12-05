import type express from "express";

/** Fixed-window per-IP limit, in memory. */
// ponytail: one process only; use a shared store (or express-rate-limit with Redis) if the market runs more than one instance.
export function perIp(max: number, windowMs: number, message = "Too many requests. Try again later."): express.RequestHandler {
  const hits = new Map<string, { n: number; until: number }>();
  return (req, res, next) => {
    const now = Date.now();
    if (hits.size > 50_000) hits.clear(); // bounded memory; costs an attacker 50k distinct /64s or IPv4s per reset
    const ip = req.ip ?? "unknown";
    // IPv6: one subscriber gets a whole /64, so count the prefix, not the address.
    const key = rateKey(ip);
    const h = hits.get(key);
    if (!h || h.until <= now) hits.set(key, { n: 1, until: now + windowMs });
    else if (++h.n > max) { res.status(429).set("Retry-After", String(Math.ceil((h.until - now) / 1000))).json({ error: message }); return; }
    next();
  };
}

/**
 * IPv4 (and IPv4-mapped IPv6) as is; other IPv6 as its /64, from the expanded address so "::" anywhere still
 * lands every host of one /64 on the same key.
 */
export function rateKey(ip: string) {
  if (!ip.includes(":") || /^::ffff:\d/i.test(ip)) return ip;
  const [head, tail] = ip.split("%")[0].toLowerCase().split("::");
  const left = head ? head.split(":") : [];
  const right = tail === undefined ? [] : tail ? tail.split(":") : [];
  const groups = tail === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right];
  return groups.slice(0, 4).map(g => (parseInt(g, 16) || 0).toString(16)).join(":") + "::/64";
}
