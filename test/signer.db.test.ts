// Needs DATABASE_URL (use a Neon branch) and MASTER_KEY. Wallet-creation test also needs RUN_TESTNET=1 + OPERATOR_*.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import express from "express";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { PrivateKey } from "@hiero-ledger/sdk";

const hasDb = !!process.env.DATABASE_URL;
const FP = "0.0.9510357";
const calls = { verify: 0, settle: 0 };
let servers: any[] = [];
let S: typeof import("../apps/market/src/signer.ts");
let sql: typeof import("../packages/shared/src/db.ts").sql;
let base = "";

async function listen(app: express.Express) {
  const srv = app.listen(0);
  await new Promise(r => srv.once("listening", r));
  servers.push(srv);
  return `http://127.0.0.1:${(srv.address() as any).port}`;
}

describe.skipIf(!hasDb)("signer (db)", () => {
  beforeAll(async () => {
    process.env.MASTER_KEY ??= randomBytes(32).toString("hex");
    // fake facilitator /supported so the signer trusts FP
    const fac = express();
    fac.get("/supported", (_q, r) => { r.json({ kinds: [{ x402Version: 2, scheme: "exact", network: "hedera:testnet", extra: { feePayer: FP } }] }); });
    process.env.FACILITATOR_URL = await listen(fac);
    process.env.EXTRA_FACILITATOR_URLS = "";

    const { marketRoutes } = await import("../packages/merchant/src/index.ts");
    const fake = {
      getSupported: async () => ({ kinds: [{ x402Version: 2, scheme: "exact", network: "hedera:testnet", extra: { feePayer: FP } }], extensions: ["bazaar"], signers: {} }),
      verify: async () => { calls.verify++; return { isValid: true }; },
      settle: async () => { calls.settle++; return { success: true, transaction: `${FP}@${Math.floor(Date.now() / 1000)}.${calls.settle}`, network: "hedera:testnet" }; },
    };
    const m = express();
    m.use(express.json());
    m.use(marketRoutes({ payTo: "0.0.2002", facilitator: fake as any, routes: {
      "POST /ok": { price: "$0.002", description: "ok", input: { q: "x" }, inputSchema: { type: "object", properties: { q: { type: "string" } }, required: ["q"] }, outputExample: {} },
      "POST /boom": { price: "$0.002", description: "boom", input: { q: "x" }, inputSchema: { type: "object", properties: { q: { type: "string" } }, required: ["q"] }, outputExample: {} },
    } }));
    m.post("/ok", (q, r) => { r.json({ echo: q.body.q }); });
    m.post("/boom", (_q, r) => { r.status(500).json({ error: "boom" }); });
    base = await listen(m);

    ({ sql } = await import("../packages/shared/src/db.ts"));
    S = await import("../apps/market/src/signer.ts");
    await sql.unsafe(readFileSync(new URL("../db/schema.sql", import.meta.url), "utf8"));
  });
  afterAll(async () => { servers.forEach(s => s.close()); await sql?.end(); });

  async function setup(budgetUsd: number) {
    const tag = randomBytes(4).toString("hex");
    const p = await S.getOrCreateProfile("test", `t-${tag}`);
    const s = S.seal(Buffer.from(PrivateKey.generateECDSA().toBytesRaw()));
    await sql`INSERT INTO wallet_keys (profile_id, enc_key, iv, tag) VALUES (${p.id}, ${s.enc}, ${s.iv}, ${s.tag})`;
    await sql`UPDATE profiles SET wallet_state = 'ready', hedera_account = '0.0.1001' WHERE id = ${p.id}`;
    await sql`UPDATE budgets SET limit_atomic = ${Math.round(budgetUsd * 1e6)} WHERE profile_id = ${p.id}`;
    const [m] = await sql`INSERT INTO merchants (name, base_url, challenge, token_hash) VALUES ('t', ${`${base}/${tag}`}, 'c', ${tag}) RETURNING id`;
    const mk = async (path: string) => (await sql`INSERT INTO listings (merchant_id, method, url, price_atomic, pay_to, input_schema, status)
      VALUES (${m.id}, 'POST', ${`${base}${path}?${tag}`}, 2000, '0.0.2002', ${sql.json({ type: "object", properties: { q: { type: "string" } }, required: ["q"] })}, 'active') RETURNING id`)[0].id;
    const [prof] = await sql`SELECT * FROM profiles WHERE id = ${p.id}`;
    return { profile: prof as any, ok: String(await mk("/ok")), boom: String(await mk("/boom")) };
  }
  const budget = async (id: string) => (await sql`SELECT * FROM budgets WHERE profile_id = ${id}`)[0];

  it("rejects over budget before signing", async () => {
    const t = await setup(0.001);
    const v = calls.verify;
    await expect(S.callService(t.profile, t.ok, { q: "a" }, 0.01)).rejects.toMatchObject({ code: "over_budget" });
    expect(calls.verify).toBe(v);
    expect(Number((await budget(t.profile.id)).reserved)).toBe(0);
  });

  it("rejects bad input and price above max_price", async () => {
    const t = await setup(1);
    await expect(S.callService(t.profile, t.ok, { nope: 1 }, 0.01)).rejects.toMatchObject({ code: "bad_input" });
    await expect(S.callService(t.profile, t.ok, { q: "a" }, 0.001)).rejects.toMatchObject({ code: "over_price" });
  });

  it("same idempotency key pays once", async () => {
    const t = await setup(1);
    const s0 = calls.settle;
    const a = await S.callService(t.profile, t.ok, { q: "a" }, 0.01, "k1");
    const b = await S.callService(t.profile, t.ok, { q: "a" }, 0.01, "k1");
    expect(a.result).toEqual({ echo: "a" });
    expect(b.replayed).toBe(true);
    expect(b.receipt.transactionId).toBe(a.receipt.transactionId);
    expect(calls.settle - s0).toBe(1);
    const bud = await budget(t.profile.id);
    expect([Number(bud.spent), Number(bud.reserved)]).toEqual([2000, 0]);
    expect((await sql`SELECT count(*)::int AS n FROM outbox WHERE event_id = ${a.receipt.hcsEventId}`)[0].n).toBe(1);
  });

  it("handler failure: not charged, reservation released", async () => {
    const t = await setup(1);
    const s0 = calls.settle;
    await expect(S.callService(t.profile, t.boom, { q: "a" }, 0.01, "k2")).rejects.toMatchObject({ code: "not_delivered" });
    expect(calls.settle).toBe(s0);
    const bud = await budget(t.profile.id);
    expect([Number(bud.spent), Number(bud.reserved)]).toEqual([0, 0]);
  });

  it.skipIf(!process.env.RUN_TESTNET)("10 parallel first calls create exactly one account", async () => {
    const p = await S.getOrCreateProfile("test", `w-${randomBytes(4).toString("hex")}`);
    const got = await Promise.all(Array.from({ length: 10 }, () => S.ensureWallet(p as any).then(w => w.account)));
    expect(new Set(got).size).toBe(1);
    expect((await sql`SELECT count(*)::int AS n FROM wallet_keys WHERE profile_id = ${p.id}`)[0].n).toBe(1);
  }, 120_000);
});
