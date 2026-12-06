import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import type express from "express";
import { z } from "zod";
import { decodePaymentRequiredHeader, decodePaymentResponseHeader, decodePaymentSignatureHeader, encodePaymentRequiredHeader } from "@x402/core/http";
import { extractTransactionFromPayload, inspectHederaTransaction } from "@x402/hedera";
import { NETWORK, USDC } from "../../../packages/shared/src/pins.ts";
import { sha256 } from "../../../packages/shared/src/canon.ts";
import { sql } from "../../../packages/shared/src/db.ts";
import { mirrorTxId } from "../../../packages/shared/src/mirror.ts";
import { browserHeaders, ownerProfile, sameOrigin } from "./oauth.ts";
import { availability, LOCAL_RELAY_TIMEOUT_MS, relayInstance } from "./local-status.ts";
import { changeSchema, changeShare, getShare, shares, type Share } from "./local-shares.ts";

// The laptop's x402 API charges the buyer through the facilitator. The relay only carries these headers.
const header = z.string().max(16384).regex(/^[A-Za-z0-9+/=_-]+$/);
const reply = z.strictObject({
  status: z.number().int().min(200).max(599).refine(s => s < 300 || s >= 400),
  headers: z.strictObject({ "payment-required": header.optional(), "payment-response": header.optional() }),
  body: z.string().max(65536),
});
type Reply = z.infer<typeof reply>;

type Job = {
  id: string; body: unknown; headers: Record<string, string>; generation: string; delivered: boolean; deadline: number;
  finish: (result?: Reply) => void;
};
const uuid = (req: express.Request) => z.uuid().safeParse(req.params.id).data;

export function mountLocalRelay(app: express.Express) {
  const recent = new Map<string, { count: number; until: number }>();
  const jobs = new Map<string, Job>();

  app.get("/local-connector.mjs", (_req, res) => {
    res.download(fileURLToPath(new URL("../public/local-connector.mjs", import.meta.url)), "local-connector.mjs");
  });
  app.get("/agent/shares", browserHeaders, async (req, res) => {
    const owner = await ownerProfile(req);
    if (!owner) { res.sendStatus(401); return; }
    res.json(await shares(owner));
  });
  app.post("/agent/shares/:id", browserHeaders, sameOrigin, async (req, res) => {
    const owner = await ownerProfile(req);
    if (!owner) { res.sendStatus(401); return; }
    const change = changeSchema.safeParse(req.body);
    const id = uuid(req);
    if (!change.success || !id) { res.status(400).json({ error: "Check the device fingerprint and action." }); return; }
    try {
      const result = await changeShare(owner, id, change.data);
      jobs.get(id)?.finish();
      res.json(result);
    } catch { res.status(409).json({ error: "Cannot change this share. Check the owner and pairing." }); }
  });

  // Outbound HTTPS polling works through the same reverse proxy as the MCP. The device gets the JSON body and,
  // the buyer's PAYMENT-SIGNATURE and Idempotency-Key. No URL, method, other headers or credentials travel to the laptop.
  app.post("/local-device/:id", async (req, res) => {
    res.set("Cache-Control", "no-store");
    const id = uuid(req);
    const secret = req.get("authorization")?.match(/^Bearer ([0-9a-f]{64})$/)?.[1];
    if (!id || !secret) { res.sendStatus(401); return; }
    const device = sha256(secret);
    const body = req.body;
    const row = await getShare(id);
    if (!row || row.device_hash !== device) { res.sendStatus(401); return; }
    const c = row.config;
    if (body?.port !== c.port || body.path !== c.path || body.health_path !== c.health_path) { res.sendStatus(403); return; }
    if (availability(row) === "paused") { res.json({ state: "paused" }); return; }
    if (body.type === "hello") { res.json({ state: "ready", generation: row.generation }); return; }
    if (body.generation !== row.generation) { res.sendStatus(409); return; }
    const job = jobs.get(id);
    if (body.type === "heartbeat" || body.type === "result") {
      if (!job?.delivered || job.id !== body.job || job.generation !== row.generation ||
          job.deadline <= Date.now() || availability(row) !== "online") { res.sendStatus(409); return; }
      if (body.type === "result") {
        const result = body.ok === true ? reply.safeParse(body.result).data : undefined;
        job.finish(result && (!result.body || isJson(result.body)) ? result : undefined);
        res.json({ received: true });
        return;
      }
    }
    const healthy = body.type === "heartbeat" ? true : body.type === "poll" ? body.healthy : undefined;
    if (typeof healthy !== "boolean") { res.sendStatus(400); return; }
    const [updated] = await sql`UPDATE local_shares SET healthy = ${healthy}, relay_instance = ${relayInstance},
      last_online = CASE WHEN ${healthy} THEN now() ELSE last_online END
      WHERE id = ${id} AND generation = ${row.generation} AND expires_at > now() AND NOT paused RETURNING id`;
    if (!updated) { res.sendStatus(409); return; }
    if (body.type === "poll") {
      const queued = jobs.get(id);
      if (queued && (!healthy || queued.generation !== row.generation)) queued.finish();
      else if (queued && !queued.delivered && queued.deadline > Date.now()) {
        queued.delivered = true;
        res.json({ state: "online", job: queued.id, body: queued.body, headers: queued.headers, deadline: queued.deadline });
        return;
      }
    }
    res.json({ state: healthy ? "online" : "offline" });
  });

  app.post("/share/:id", async (req, res) => {
    res.set({ "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    const id = uuid(req);
    const row = id ? await getShare(id) : undefined;
    if (!row || !["active", "verifying"].includes(row.publication)) { res.sendStatus(404); return; }
    // Exact route match keeps the quoted resource and the forwarded route identical.
    const url = new URL(row.url);
    if (req.originalUrl !== url.pathname || req.headers.host !== url.host || req.protocol !== url.protocol.slice(0, -1)) {
      res.sendStatus(400); return;
    }
    if (availability(row) !== "online") { res.status(503).json({ error: "Local merchant unavailable." }); return; }
    const body = req.body ?? {};
    if (typeof body !== "object" || Buffer.byteLength(JSON.stringify(body)) > 16384) {
      res.status(422).json({ error: "Send a JSON body up to 16 KiB." }); return;
    }
    if (busy(row)) { res.sendStatus(429); return; }
    const payment = req.get("payment-signature");
    let attributionKey: string | undefined;
    const headers: Record<string, string> = {};
    // Lets a merchant SDK replay a paid response to a retry instead of selling it twice.
    const idempotency = req.get("idempotency-key");
    if (idempotency !== undefined) {
      if (!/^[\x21-\x7e]{16,200}$/.test(idempotency)) { res.status(400).json({ error: "Idempotency-Key must be 16 to 200 visible ASCII characters." }); return; }
      headers["idempotency-key"] = idempotency;
    }
    if (payment !== undefined) {
      let key: string;
      try {
        if (!header.safeParse(payment).success) throw new Error();
        const payload = decodePaymentSignatureHeader(payment);
        const tx = inspectHederaTransaction(extractTransactionFromPayload(payload.payload as any));
        // Until the route is listed, only the market's test buyer may pay it.
        if (row.publication === "verifying" &&
            !tx.tokenTransfers[USDC]?.some(t => t.accountId === process.env.TESTBUYER_ID && BigInt(t.amount) < 0n)) {
          res.sendStatus(403); return;
        }
        key = tx.transactionId;
        if (payload.resource?.url === row.url && payload.accepted.payTo === row.pay_to &&
            payload.accepted.asset === USDC && payload.accepted.network === NETWORK) attributionKey = key;
      } catch { res.status(400).json({ error: "Invalid PAYMENT-SIGNATURE." }); return; }
      // A signed transfer reaches the laptop at most once, so a replay cannot buy a second execution.
      const [claim] = await sql`INSERT INTO local_payment_claims (payment_key, share_id)
        SELECT ${key}, id FROM local_shares WHERE id = ${row.id} AND generation = ${row.generation}
        AND NOT paused AND healthy AND relay_instance = ${relayInstance} AND last_online > now() - interval '30 seconds'
        AND expires_at > now() ON CONFLICT DO NOTHING RETURNING share_id`;
      if (!claim) { res.sendStatus(409); return; }
      headers["payment-signature"] = payment;
    }
    if (busy(row)) { res.sendStatus(429); return; }
    const { id: shareId, generation } = row;
    recent.get(shareId)!.count++;
    const result = await new Promise<Reply | undefined>(resolve => {
      const timer = setTimeout(() => finish(), LOCAL_RELAY_TIMEOUT_MS);
      function finish(value?: Reply) {
        clearTimeout(timer);
        jobs.delete(shareId);
        resolve(value);
      }
      jobs.set(shareId, { id: randomUUID(), body, headers, generation,
        delivered: false, deadline: Date.now() + LOCAL_RELAY_TIMEOUT_MS, finish });
    });
    if (!result) { res.status(502).json({ error: "Local execution unavailable or failed." }); return; }
    const receipt = result.headers["payment-response"];
    if (receipt) {
      res.set("PAYMENT-RESPONSE", receipt);
      if (attributionKey && result.status < 300) recordRelaySettlement(attributionKey, receipt);
    }
    const quoted = result.headers["payment-required"];
    if (quoted) {
      try {
        // The laptop quotes its loopback URL. Buyers see the public share URL instead.
        const required = decodePaymentRequiredHeader(quoted);
        res.set("PAYMENT-REQUIRED", encodePaymentRequiredHeader({ ...required, resource: { ...required.resource, url: row.url } }));
      } catch { res.status(502).json({ error: "Local API sent an invalid x402 quote." }); return; }
    }
    if (!result.body) { res.status(result.status).end(); return; }
    res.status(result.status).type("application/json").send(result.body);
  });

  // One outstanding job per share, at most 128 overall, and 30 forwarded requests per share per minute.
  function busy(row: Share) {
    if (jobs.has(row.id) || jobs.size >= 128) return true;
    let window = recent.get(row.id);
    if (!window || window.until <= Date.now()) {
      window = { count: 0, until: Date.now() + 60_000 };
      recent.set(row.id, window);
      const current = window;
      setTimeout(() => { if (recent.get(row.id) === current) recent.delete(row.id); }, 60_000).unref();
    }
    return window.count >= 30;
  }
}

// Keep the matching receipt for relay diagnostics without delaying the paid response.
function recordRelaySettlement(key: string, header: string) {
  try {
    const receipt = decodePaymentResponseHeader(header);
    if (!receipt.success || receipt.network !== NETWORK || mirrorTxId(receipt.transaction) !== mirrorTxId(key)) return;
  } catch { return; }
  void sql`UPDATE local_payment_claims SET settlement_reported_at = now() WHERE payment_key = ${key}`
    .catch(() => console.warn("Could not record a local settlement receipt."));
}

function isJson(text: string) {
  try { JSON.parse(text); return true; } catch { return false; }
}
