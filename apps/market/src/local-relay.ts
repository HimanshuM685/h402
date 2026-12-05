import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import type express from "express";
import { z } from "zod";
import { decodePaymentSignatureHeader } from "@x402/core/http";
import { extractTransactionFromPayload, inspectHederaTransaction } from "@x402/hedera";
import { marketRoutes, type MarketRoutesConfig } from "../../../packages/merchant/src/index.ts";
import { USDC } from "../../../packages/shared/src/pins.ts";
import { canonical, sha256 } from "../../../packages/shared/src/canon.ts";
import { sql } from "../../../packages/shared/src/db.ts";
import { browserHeaders, ownerProfile, sameOrigin } from "./oauth.ts";
import { availability, relayInstance } from "./local-status.ts";
import { changeSchema, changeShare, getShare, shares, type Config, type Share } from "./local-shares.ts";

function schemaFor(c: Config) {
  return {
    type: "object", additionalProperties: false, required: Object.keys(c.example),
    properties: Object.fromEntries(Object.entries(c.example).map(([key, value]) => [key, { type: typeof value }])),
  };
}

function validBody(c: Config, body: any) {
  return body && typeof body === "object" && !Array.isArray(body) &&
    Buffer.byteLength(JSON.stringify(body)) <= 16384 &&
    Object.keys(body).length === Object.keys(c.example).length &&
    Object.entries(c.example).every(([k, v]) => Object.hasOwn(body, k) && typeof body[k] === typeof v &&
      (typeof v !== "number" || Number.isFinite(body[k])));
}

type Job = {
  id: string; body: unknown; generation: string; delivered: boolean; deadline: number;
  finish: (result?: unknown) => void;
};
const uuid = (req: express.Request) => z.uuid().safeParse(req.params.id).data;

export function mountLocalRelay(app: express.Express, facilitator?: MarketRoutesConfig["facilitator"]) {
  const recent = new Map<string, { count: number; until: number }>();
  const jobs = new Map<string, Job>();
  const gates = new Map<string, express.Router>();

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

  // Outbound HTTPS polling works through the same reverse proxy as the MCP.
  // The device gets JSON data only. No URL, method, buyer headers or credentials travel to the laptop.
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
    if (body.type === "result") {
      const job = jobs.get(id);
      if (!job?.delivered || job.id !== body.job || job.generation !== row.generation ||
          job.deadline <= Date.now() || availability(row) !== "online") { res.sendStatus(409); return; }
      job.finish(body.ok === true && body.result && typeof body.result === "object" &&
        Buffer.byteLength(JSON.stringify(body.result)) <= 65536 ? body.result : undefined);
      res.json({ received: true });
      return;
    }
    if (body.type !== "poll" || typeof body.healthy !== "boolean") { res.sendStatus(400); return; }
    const [updated] = await sql`UPDATE local_shares SET healthy = ${body.healthy}, relay_instance = ${relayInstance},
      last_online = CASE WHEN ${body.healthy} THEN now() ELSE last_online END
      WHERE id = ${id} AND generation = ${row.generation} AND expires_at > now() AND NOT paused RETURNING id`;
    if (!updated) { res.sendStatus(409); return; }
    const job = jobs.get(id);
    if (job && (!body.healthy || job.generation !== row.generation)) job.finish();
    else if (job && !job.delivered && job.deadline > Date.now()) {
      job.delivered = true;
      res.json({ state: "online", job: job.id, body: job.body, deadline: job.deadline });
      return;
    }
    res.json({ state: body.healthy ? "online" : "offline" });
  });

  app.post("/share/:id", async (req, res, next) => {
    res.set({ "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    const id = uuid(req);
    const row = id ? await getShare(id) : undefined;
    if (!row || !["active", "verifying"].includes(row.publication)) { res.sendStatus(404); return; }
    // Exact route match prevents a middleware miss (e.g. trailing slash, query or encoded path).
    const url = new URL(row.url);
    if (req.originalUrl !== url.pathname || req.headers.host !== url.host || req.protocol !== url.protocol.slice(0, -1)) {
      res.sendStatus(400); return;
    }
    if (availability(row) !== "online") { res.status(503).json({ error: "Local merchant unavailable." }); return; }
    if (jobs.has(row.id) || jobs.size >= 128) { res.sendStatus(429); return; }
    const window = recent.get(row.id);
    if (window && window.until > Date.now() && window.count >= 12) { res.sendStatus(429); return; }
    const c = row.config;
    let gate = gates.get(row.id);
    if (!gate) {
      if (gates.size >= 256) gates.delete(gates.keys().next().value!);
      gate = marketRoutes({ payTo: c.payTo, facilitator, routes: {
        [`POST ${url.pathname}`]: { name: c.name, description: c.description, price: `$${c.price}`,
          input: c.example, inputSchema: schemaFor(c), outputExample: {} },
      } });
      gates.set(row.id, gate);
    }
    res.locals.share = row;
    gate(req, res, next);
  }, async (req, res) => {
    const row: Share = res.locals.share;
    if (!validBody(row.config, req.body)) { res.status(422).json({ error: "Invalid input." }); return; }
    let key: string;
    try {
      const payload = decodePaymentSignatureHeader(req.get("payment-signature") ?? "");
      if (payload.resource?.url !== row.url) throw new Error();
      const tx = inspectHederaTransaction(extractTransactionFromPayload(payload.payload as any));
      if (row.publication === "verifying" &&
          (canonical(req.body) !== canonical(row.config.example) ||
          !tx.tokenTransfers[USDC]?.some(t => t.accountId === process.env.TESTBUYER_ID && BigInt(t.amount) < 0n))) {
        res.sendStatus(403);
        return;
      }
      key = tx.transactionId;
    } catch { res.sendStatus(400); return; }
    // Re-check after facilitator verification. A signed transfer can fund at most one local execution.
    const [claim] = await sql`INSERT INTO local_payment_claims (payment_key, share_id)
      SELECT ${key}, id FROM local_shares WHERE id = ${row.id} AND generation = ${row.generation}
      AND NOT paused AND healthy AND relay_instance = ${relayInstance} AND last_online > now() - interval '30 seconds'
      AND expires_at > now() ON CONFLICT DO NOTHING RETURNING share_id`;
    if (!claim) { res.sendStatus(409); return; }
    if (jobs.has(row.id) || jobs.size >= 128) { res.sendStatus(429); return; }
    let window = recent.get(row.id);
    if (!window || window.until <= Date.now()) {
      window = { count: 0, until: Date.now() + 60_000 };
      recent.set(row.id, window);
      const current = window;
      setTimeout(() => { if (recent.get(row.id) === current) recent.delete(row.id); }, 60_000).unref();
    }
    if (window.count >= 12) { res.sendStatus(429); return; }
    window.count++;
    const result = await new Promise<unknown>(resolve => {
      const timer = setTimeout(() => finish(), 25_000);
      function finish(value?: unknown) {
        clearTimeout(timer);
        jobs.delete(row.id);
        resolve(value);
      }
      jobs.set(row.id, { id: randomUUID(), body: req.body, generation: row.generation,
        delivered: false, deadline: Date.now() + 25_000, finish });
    });
    if (result === undefined) { res.status(502).json({ error: "Local execution unavailable or failed." }); return; }
    res.json(result);
  });
}
