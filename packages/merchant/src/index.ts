// @market/merchant: put x402 (Hedera exact) payments + Bazaar discovery metadata in front of Express routes,
// and answer the marketplace's route-control challenge.
import { Router, type Request, type RequestHandler, type Response } from "express";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { HTTPFacilitatorClient, type FacilitatorClient } from "@x402/core/server";
import { ExactHederaScheme } from "@x402/hedera/exact/server";
import { bazaarResourceServerExtension, declareDiscoveryExtension } from "@x402/extensions/bazaar";
import { FACILITATOR_URL, NETWORK } from "../../shared/src/pins.ts";
import { canonical, sha256 } from "../../shared/src/canon.ts";

export type PaidRoute = {
  name?: string; // Display name in the public marketplace
  price: string; // "$0.002" (USD, settles in pinned testnet USDC)
  description: string;
  input: Record<string, unknown>; // example input
  inputSchema: Record<string, unknown>; // JSON Schema (properties/required)
  outputExample: unknown;
};

export type MarketRoutesConfig = {
  payTo: string; // Hedera account receiving USDC, must be associated with USDC
  routes: Record<string, PaidRoute>; // key: "POST /search"
  challenges?: () => string[]; // marketplace challenge strings to serve; default env MARKET_CHALLENGE (comma list)
  facilitator?: FacilitatorClient; // default: HTTP facilitator at FACILITATOR_URL
  idempotency?: { ttlMs?: number; maxEntries?: number; maxBytes?: number }; // paid-response replay store, default 24 h, 1000 entries, 32 MiB
};

export function marketRoutes(cfg: MarketRoutesConfig): Router {
  const server = new x402ResourceServer(cfg.facilitator ?? new HTTPFacilitatorClient({ url: FACILITATOR_URL }))
    .register(NETWORK, new ExactHederaScheme())
    .registerExtension(bazaarResourceServerExtension);

  const routes = Object.fromEntries(Object.entries(cfg.routes).map(([key, r]) => [key, {
    accepts: [{ scheme: "exact", price: r.price, network: NETWORK, payTo: cfg.payTo }],
    serviceName: r.name?.trim().slice(0, 120) || undefined,
    description: r.description,
    mimeType: "application/json",
    extensions: declareDiscoveryExtension({
      ...(/^(GET|HEAD|DELETE)\s/i.test(key) ? {} : { bodyType: "json" }), // query-param routes declare no body
      input: r.input,
      inputSchema: r.inputSchema,
      output: { example: r.outputExample },
    } as any),
  }]));

  const challenges = cfg.challenges ?? (() => (process.env.MARKET_CHALLENGE ?? "").split(",").filter(Boolean));
  const router = Router();
  router.get("/.well-known/market-challenge", (_req, res) => { res.type("text/plain").send(challenges().join("\n")); });
  router.use(idempotentReplay(Object.keys(cfg.routes), cfg.idempotency));
  router.use(paymentMiddleware(routes as any, server));
  return router;
}

type Stored = { body: string; status?: number; type?: string; receipt?: string; payload?: Buffer; expires: number };

/**
 * A paid request that carries an Idempotency-Key is sold once. Its settled response is kept, and a retry with the
 * same key and body gets that response again before any 402, so a client that lost the response never pays twice.
 * Keys need at least 16 characters, since knowing the key and body is enough to read the stored response.
 * The same key with another body gets 422, and a retry while the first call is still running gets 409.
 */
function idempotentReplay(routeKeys: string[], opts: MarketRoutesConfig["idempotency"] = {}): RequestHandler {
  const paid = new Set(routeKeys.map(k => k.replace(/\s+/, " ").toUpperCase()));
  const ttl = opts.ttlMs ?? 24 * 60 * 60 * 1000;
  const max = opts.maxEntries ?? 1000;
  const maxBytes = opts.maxBytes ?? 32 << 20; // total stored bodies: 1000 entries of up to 1 MiB would be 1 GB
  const store = new Map<string, Stored>();
  let bytes = 0;
  const drop = (k: string) => { bytes -= store.get(k)?.payload?.length ?? 0; store.delete(k); };

  return (req: Request, res: Response, next) => {
    const key = req.get("idempotency-key");
    if (!key || !paid.has(`${req.method} ${req.path}`.toUpperCase())) return next();
    if (!/^[\x21-\x7e]{16,200}$/.test(key)) {
      res.status(400).json({ error: "Idempotency-Key must be 16 to 200 visible ASCII characters." });
      return;
    }
    const id = sha256(`${req.method} ${req.path}\n${key}`);
    // The query is part of the request: GET /swap-status?txHash=B must not replay the answer for txHash=A.
    const body = sha256(canonical({ body: req.body ?? null, query: req.query ?? {} }));
    const now = Date.now();
    for (const [k, v] of store) if (v.expires <= now) drop(k); else break;
    const entry = store.get(id);
    if (entry && entry.body !== body) {
      res.status(422).json({ error: "This Idempotency-Key was already used with a different request body." });
      return;
    }
    if (entry?.payload) {
      res.status(entry.status!).set({ "Idempotent-Replayed": "true", ...(entry.type ? { "Content-Type": entry.type } : {}),
        ...(entry.receipt ? { "PAYMENT-RESPONSE": entry.receipt } : {}) }).end(entry.payload);
      return;
    }
    if (entry) { res.status(409).json({ error: "A request with this Idempotency-Key is still running. Retry shortly." }); return; }
    if (!req.get("payment-signature")) return next(); // unpaid quote: nothing to reserve yet

    if (store.size >= max) drop(store.keys().next().value!);
    const pending: Stored = { body, expires: now + ttl };
    store.set(id, pending);
    // Wrap before the x402 middleware, which buffers the handler's output and flushes it here after settlement.
    const chunks: Buffer[] = [];
    let size = 0;
    const capture = (chunk: unknown, encoding?: unknown) => {
      if (chunk == null || typeof chunk === "function" || size > 1 << 20) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string, typeof encoding === "string" ? encoding as BufferEncoding : "utf8");
      size += buf.length;
      chunks.push(buf);
    };
    const write = res.write.bind(res) as (...a: unknown[]) => boolean;
    const end = res.end.bind(res) as (...a: unknown[]) => Response;
    res.write = ((...a: unknown[]) => { capture(a[0], a[1]); return write(...a); }) as Response["write"];
    res.end = ((...a: unknown[]) => { capture(a[0], a[1]); return end(...a); }) as Response["end"];
    res.once("close", () => {
      const receipt = res.getHeader("payment-response");
      if (store.get(id) !== pending) return;
      if (!res.writableFinished || res.statusCode >= 400 || !receipt || size > 1 << 20) { store.delete(id); return; }
      Object.assign(pending, { status: res.statusCode, type: res.getHeader("content-type")?.toString(),
        receipt: String(receipt), payload: Buffer.concat(chunks) });
      bytes += pending.payload!.length;
      // Over budget: forget the oldest stored responses (their retries then get a fresh 402, never a double charge
      // without a new payment).
      for (const [k, v] of store) { if (bytes <= maxBytes) break; if (k !== id && v.payload) drop(k); } // keep in-flight 409 guards
    });
    next();
  };
}
