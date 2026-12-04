// Needs DATABASE_URL (use a Neon branch or a throwaway Postgres) and MASTER_KEY. Rows it creates are deleted afterwards.
// Wallet-creation test also needs RUN_TESTNET=1 + OPERATOR_*.
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import express from "express";
import { randomBytes } from "node:crypto";
import { PrivateKey } from "@hiero-ledger/sdk";

const hasDb = !!process.env.DATABASE_URL;
const FP = "0.0.9510357";
const calls = { verify: 0, settle: 0 };
const servers: any[] = [];
let S: typeof import("../apps/market/src/signer.ts");
let C: typeof import("../apps/market/src/catalog.ts");
let sql: typeof import("../packages/shared/src/db.ts").sql;
let base = "";
let price = "$0.002";
let challenge = "";
const schema = { type: "object", properties: { q: { type: "string" } }, required: ["q"] };

async function listen(app: express.Express) {
  const srv = app.listen(0);
  await new Promise(r => srv.once("listening", r));
  servers.push(srv);
  return `http://127.0.0.1:${(srv.address() as any).port}`;
}

describe.skipIf(!hasDb)("signer + catalog (db)", () => {
  beforeAll(async () => {
    process.env.MASTER_KEY ??= randomBytes(32).toString("hex");
    process.env.TESTBUYER_ID = "0.0.3003";
    process.env.TESTBUYER_KEY = PrivateKey.generateECDSA().toStringRaw();
    const fac = express();
    fac.get("/supported", (_q, r) => { r.json({ kinds: [{ x402Version: 2, scheme: "exact", network: "hedera:testnet", extra: { feePayer: FP } }] }); });
    process.env.FACILITATOR_URL = await listen(fac);
    process.env.EXTRA_FACILITATOR_URLS = "";

    const { marketRoutes } = await import("../packages/merchant/src/index.ts");
    const fake = {
      getSupported: async () => ({ kinds: [{ x402Version: 2, scheme: "exact", network: "hedera:testnet", extra: { feePayer: FP } }], extensions: ["bazaar"], signers: {} }),
      verify: async () => { calls.verify++; return { isValid: true }; },
      settle: async () => { calls.settle++; return { success: true, transaction: "0.0.666@1.1", network: "hedera:testnet" }; },
    };
    const route = (description: string) => ({ name: description === "ok" ? "Public Search" : undefined, price, description, input: { q: "x" }, inputSchema: schema, outputExample: {} });
    const m = express();
    m.use(express.json());
    m.use(marketRoutes({ payTo: "0.0.2002", facilitator: fake as any, challenges: () => [challenge], routes: {
      "POST /ok": route("ok"), "POST /boom": route("boom"), "POST /created": route("created"), "GET /get": route("get"),
    } }));
    m.post("/ok", (q, r) => { r.json({ echo: q.body.q }); });
    m.post("/boom", (_q, r) => { r.status(500).json({ error: "boom" }); });
    m.post("/created", (q, r) => { r.status(201).json({ made: q.body.q }); });
    m.get("/get", (q, r) => { r.json({ got: q.query.q }); });
    base = await listen(m);

    const db = await import("../packages/shared/src/db.ts");
    sql = db.sql;
    S = await import("../apps/market/src/signer.ts");
    C = await import("../apps/market/src/catalog.ts");
    await db.applySchema();
  });

  afterAll(async () => {
    servers.forEach(s => s.close());
    if (!sql) return;
    // remove everything this run created, so fake events never reach a real HCS topic
    await sql`DELETE FROM outbox WHERE payload->>'listingId' IN (SELECT id::text FROM listings WHERE url LIKE ${base + "%"})`;
    await sql`DELETE FROM purchases WHERE listing_id IN (SELECT id FROM listings WHERE url LIKE ${base + "%"})`;
    await sql`DELETE FROM listings WHERE url LIKE ${base + "%"}`;
    await sql`DELETE FROM merchants WHERE base_url = ${base}`;
    const ps = await sql`SELECT id FROM profiles WHERE issuer = 'test'`;
    for (const t of ["purchases", "budgets", "wallet_keys"]) await sql`DELETE FROM ${sql(t)} WHERE profile_id IN ${sql(ps.map(p => p.id))}`;
    await sql`DELETE FROM profiles WHERE issuer = 'test'`;
    await sql.end();
  });

  let merchant: any;
  async function setup(budgetUsd: number) {
    const tag = randomBytes(4).toString("hex");
    const p = await S.getOrCreateProfile("test", `t-${tag}`);
    const s = S.seal(Buffer.from(PrivateKey.generateECDSA().toBytesRaw()));
    await sql`INSERT INTO wallet_keys (profile_id, enc_key, iv, tag) VALUES (${p.id}, ${s.enc}, ${s.iv}, ${s.tag})`;
    await sql`UPDATE profiles SET wallet_state = 'ready', hedera_account = '0.0.1001' WHERE id = ${p.id}`;
    await sql`UPDATE budgets SET limit_atomic = ${Math.round(budgetUsd * 1e6)} WHERE profile_id = ${p.id}`;
    if (!merchant) [merchant] = await sql`INSERT INTO merchants (name, base_url, challenge, token_hash) VALUES ('t', ${base}, 'c', ${tag}) RETURNING id`;
    const mk = async (method: string, path: string) => (await sql`INSERT INTO listings (merchant_id, method, url, price_atomic, pay_to, input_schema, status)
      VALUES (${merchant.id}, ${method}, ${`${base}${path}?${tag}`}, 2000, '0.0.2002', ${sql.json(schema)}, 'active') RETURNING id`)[0].id;
    const [prof] = await sql`SELECT * FROM profiles WHERE id = ${p.id}`;
    return { profile: prof as any, ok: String(await mk("POST", "/ok")), boom: String(await mk("POST", "/boom")),
      created: String(await mk("POST", "/created")), get: String(await mk("GET", "/get")) };
  }
  const budget = async (id: string) => {
    const [b] = await sql`SELECT * FROM budgets WHERE profile_id = ${id}`;
    return [Number(b.spent), Number(b.reserved)];
  };

  it("rejects over budget before signing", async () => {
    const t = await setup(0.001);
    const v = calls.verify;
    await expect(S.callService(t.profile, t.ok, { q: "a" }, 0.01)).rejects.toMatchObject({ code: "over_budget" });
    expect(calls.verify).toBe(v);
    expect(await budget(t.profile.id)).toEqual([0, 0]);
  });

  it("pays from a wallet-linked profile only for an approved endpoint version", async () => {
    const t = await setup(0.01);
    const profile = { ...t.profile, issuer: S.walletIssuer };
    const mirror = await import("../packages/shared/src/mirror.ts");
    const balance = vi.spyOn(mirror, "tokenBalance").mockResolvedValue(0n);
    const call = (q: string) => S.callService(profile, t.ok, { q }, 0.01, q);
    try {
      const settled = calls.settle;
      await expect(call("first")).rejects.toMatchObject({ code: "approval_required" });
      await sql`INSERT INTO approved_listings (profile_id, listing_id, version) VALUES (${profile.id}, ${t.ok}, 0)`;
      await expect(call("first")).rejects.toMatchObject({ code: "insufficient_funds" });
      expect(calls.settle).toBe(settled);
      balance.mockResolvedValue(10000n);
      const paid = await call("first");
      expect(paid).toMatchObject({ receipt: { amountUsd: 0.002 }, result: { echo: "first" } });
      expect(await budget(profile.id)).toEqual([2000, 0]);
      await sql`UPDATE listings SET version = 1 WHERE id = ${t.ok}`;
      await expect(call("second")).rejects.toMatchObject({ code: "approval_required" });
      expect(await call("first")).toMatchObject({ replayed: true });
      expect(calls.settle).toBe(settled + 1);
    } finally {
      balance.mockRestore();
    }
  });

  it("rejects bad input, bad max_price and price above max_price", async () => {
    const t = await setup(1);
    await expect(S.callService(t.profile, t.ok, { nope: 1 }, 0.01)).rejects.toMatchObject({ code: "bad_input" });
    await expect(S.callService(t.profile, t.ok, { q: "a" }, NaN)).rejects.toMatchObject({ code: "bad_input" });
    await expect(S.callService(t.profile, t.ok, { q: "a" }, 0.001)).rejects.toMatchObject({ code: "over_price" });
  });

  it("same idempotency key pays once and replays the stored result; receipt uses our signed tx id", async () => {
    const t = await setup(1);
    const s0 = calls.settle;
    const a = await S.callService(t.profile, t.ok, { q: "a" }, 0.01, "k1");
    const b = await S.callService(t.profile, t.ok, { q: "a" }, 0.01, "k1");
    expect(a.result).toEqual({ echo: "a" });
    expect(b).toMatchObject({ replayed: true, result: { echo: "a" } });
    expect(b.receipt.transactionId).toBe(a.receipt.transactionId);
    expect(a.receipt.transactionId).toMatch(new RegExp(`^${FP}@`)); // not the merchant's "0.0.666@1.1"
    expect(calls.settle - s0).toBe(1);
    expect(await budget(t.profile.id)).toEqual([2000, 0]);
    expect((await sql`SELECT count(*)::int AS n FROM outbox WHERE event_id = ${a.receipt.hcsEventId}`)[0].n).toBe(1);
  });

  it("no key: repeat in the same window replays, does not pay again", async () => {
    const t = await setup(1);
    const s0 = calls.settle;
    await S.callService(t.profile, t.ok, { q: "z" }, 0.01);
    const again = await S.callService(t.profile, t.ok, { q: "z" }, 0.01);
    expect(again).toMatchObject({ replayed: true, result: { echo: "z" } });
    expect(calls.settle - s0).toBe(1);
  });

  it("201 counts as delivered (the middleware settles it)", async () => {
    const t = await setup(1);
    const r = await S.callService(t.profile, t.created, { q: "c" }, 0.01, "k3");
    expect(r.result).toEqual({ made: "c" });
    expect(await budget(t.profile.id)).toEqual([2000, 0]);
  });

  it("GET routes receive input as query params", async () => {
    const t = await setup(1);
    expect((await S.callService(t.profile, t.get, { q: "hello" }, 0.01, "k4")).result).toEqual({ got: "hello" });
  });

  it("handler failure: not settled, signed tx kept with budget held, retry never pays twice", async () => {
    const t = await setup(1);
    const s0 = calls.settle;
    await expect(S.callService(t.profile, t.boom, { q: "a" }, 0.01, "k2")).rejects.toMatchObject({ code: "not_delivered" });
    expect(calls.settle).toBe(s0);
    expect(await budget(t.profile.id)).toEqual([0, 2000]);
    const v = calls.verify;
    await expect(S.callService(t.profile, t.boom, { q: "a" }, 0.01, "k2")).rejects.toMatchObject({ code: "in_progress" });
    expect(calls.verify).toBe(v); // nothing re-sent
    const [row] = await sql`SELECT state FROM purchases WHERE profile_id = ${t.profile.id}`;
    expect(row.state).toBe("signed");
  });

  describe("catalog activation", () => {
    let m: any;
    let listingId: number;
    beforeAll(async () => {
      const created = await C.createMerchant("Hedera Demo Merchant", base);
      challenge = created.challenge;
      m = await C.merchantByToken(created.token);
      listingId = (await C.addListing(m, "POST", "/ok")).listingId;
    });

    it("activates after a settled, policy-checked test purchase and publishes once", async () => {
      const [r] = await C.verifyMerchant(m);
      expect(r).toMatchObject({ status: "active", version: 1 });
      for (const q of ["public search", "hedera demo", "0.0.2002"]) {
        expect(await C.searchListings(q)).toContainEqual(expect.objectContaining({
          serviceId: String(listingId), name: "Public Search", merchant: "Hedera Demo Merchant", payTo: "0.0.2002",
        }));
      }
      expect(await C.searchListings("public search", undefined, { after: String(listingId) })).toEqual([]);
      expect(await C.searchListings("public search", undefined, { method: "GET" })).toEqual([]);
      expect((await C.verifyMerchant(m)).length).toBe(0); // nothing pending: no second test purchase
      const ev = await sql`SELECT payload->>'type' AS t FROM outbox WHERE payload->>'listingId' = ${String(listingId)} ORDER BY created_at`;
      expect(ev.map(e => e.t)).toEqual(["listing.published", "payment.settled"]);
    });

    it("disable, then re-add: goes back to pending and re-verifies as listing.updated", async () => {
      await C.disableListing(m, listingId);
      await expect(C.disableListing(m, listingId)).rejects.toThrow(/already disabled/);
      expect((await C.addListing(m, "POST", "/ok")).status).toBe("pending");
      const [r] = await C.verifyMerchant(m);
      expect(r).toMatchObject({ status: "active", version: 3 });
      const ev = await sql`SELECT payload->>'type' AS t FROM outbox WHERE payload->>'listingId' = ${String(listingId)} AND payload->>'type' LIKE 'listing.%'`;
      expect(ev.map(e => e.t).sort()).toEqual(["listing.disabled", "listing.published", "listing.updated"]);
    });

    it("refuses a test purchase above the cap", async () => {
      const other = await C.addListing(m, "POST", "/created");
      price = "$5"; // merchant routes were built at startup, so build a pricey route on a fresh app
      const { marketRoutes } = await import("../packages/merchant/src/index.ts");
      const app = express();
      app.use(express.json());
      app.use(marketRoutes({ payTo: "0.0.2002", facilitator: { getSupported: async () => ({ kinds: [{ x402Version: 2, scheme: "exact", network: "hedera:testnet", extra: { feePayer: FP } }], extensions: [], signers: {} }), verify: async () => ({ isValid: true }), settle: async () => ({ success: true }) } as any,
        challenges: () => [challenge], routes: { "POST /pricey": { price: "$5", description: "p", input: { q: "x" }, inputSchema: schema, outputExample: {} } } }));
      app.post("/pricey", (_q, r) => { r.json({}); });
      const pbase = await listen(app);
      const pm = await C.createMerchant("pricey", pbase);
      challenge = pm.challenge;
      const pmm = await C.merchantByToken(pm.token);
      await C.addListing(pmm, "POST", "/pricey");
      const [r] = await C.verifyMerchant(pmm);
      expect(r.status).toBe("pending");
      expect(r.error).toMatch(/test-purchase cap/);
      await sql`DELETE FROM listings WHERE merchant_id = ${pmm.id}`;
      await sql`DELETE FROM merchants WHERE id = ${pmm.id}`;
      expect(other.status).toBe("pending");
    });
  });

  it.skipIf(!process.env.RUN_TESTNET)("10 parallel first calls create exactly one account", async () => {
    const p = await S.getOrCreateProfile("test", `w-${randomBytes(4).toString("hex")}`);
    const got = await Promise.all(Array.from({ length: 10 }, () => S.ensureWallet(p as any).then(w => w.account)));
    expect(new Set(got).size).toBe(1);
    expect((await sql`SELECT count(*)::int AS n FROM wallet_keys WHERE profile_id = ${p.id}`)[0].n).toBe(1);
  }, 120_000);
});
