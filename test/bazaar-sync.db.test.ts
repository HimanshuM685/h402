// Bazaar import (apps/market/src/discovery.ts). Needs DATABASE_URL; uses a fake facilitator Bazaar.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import express from "express";

const hasDb = !!process.env.DATABASE_URL;
const OURS = "https://ours.bazaar-test.example/search";
const THEIRS = "https://theirs.bazaar-test.example/quote";
let items: any[] = [];
let hits = 0;
let server: any;
let D: typeof import("../apps/market/src/discovery.ts");
let sql: typeof import("../packages/shared/src/db.ts").sql;

const item = (resource: string, amount: string) => ({
  resource, type: "http", x402Version: 2, serviceName: "Quote", description: "a quote",
  accepts: [{ scheme: "exact", network: "hedera:testnet", asset: "0.0.429274", amount, payTo: "0.0.7007" }],
  extensions: { bazaar: { info: { input: { method: "POST", body: { q: "x" } } }, schema: { properties: { input: { properties: { body: { type: "object" } } } } } } },
});
const row = async (url: string) => (await sql`SELECT * FROM listings WHERE url = ${url}`)[0];

describe.skipIf(!hasDb)("bazaar sync (db)", () => {
  beforeAll(async () => {
    const app = express();
    app.get("/discovery/resources", (_q, r) => { hits++; r.json({ items, pagination: { total: items.length } }); });
    server = app.listen(0);
    await new Promise(r => server.once("listening", r));
    process.env.FACILITATOR_URL = `http://127.0.0.1:${server.address().port}`;
    const db = await import("../packages/shared/src/db.ts");
    sql = db.sql;
    await db.applySchema();
    D = await import("../apps/market/src/discovery.ts");
    // An h402-verified listing on the same URL as a Bazaar entry must never be overwritten.
    const [m] = await sql`INSERT INTO merchants (name, base_url, challenge, token_hash) VALUES ('ours', 'https://ours.bazaar-test.example', 'c', 'bazaar-test-ours') RETURNING id`;
    await sql`INSERT INTO listings (merchant_id, method, url, price_atomic, pay_to, status, version) VALUES (${m.id}, 'POST', ${OURS}, 10000, '0.0.1001', 'active', 3)`;
  });
  afterAll(async () => {
    await sql`DELETE FROM listings WHERE url IN (${OURS}, ${THEIRS})`;
    await sql`DELETE FROM merchants WHERE base_url LIKE '%bazaar-test.example'`;
    server?.close();
    await sql.end();
  });

  it("imports new endpoints as payable listings and leaves h402 listings alone", async () => {
    items = [item(OURS, "1"), item(THEIRS, "20000")];
    await D.syncBazaar();
    const theirs = await row(THEIRS);
    expect(theirs).toMatchObject({ source: "bazaar", status: "active", pay_to: "0.0.7007", version: 1, display_name: "Quote" });
    expect(String(theirs.price_atomic)).toBe("20000");
    expect(await row(OURS)).toMatchObject({ source: "h402", pay_to: "0.0.1001", version: 3 });
  });

  it("bumps the version only when terms change, and disables endpoints that left the Bazaar", async () => {
    await D.syncBazaar();
    expect((await row(THEIRS)).version).toBe(1);
    items = [item(THEIRS, "30000")];
    await D.syncBazaar();
    expect(await row(THEIRS)).toMatchObject({ version: 2, status: "active" });
    items = [];
    await D.syncBazaar();
    expect(await row(THEIRS)).toMatchObject({ version: 3, status: "disabled" });
    expect((await row(OURS)).status).toBe("active");
  });

  it("refreshBazaar hits the Bazaar at most once per TTL", async () => {
    hits = 0;
    await D.refreshBazaar();
    await D.refreshBazaar();
    expect(hits).toBe(1);
  });
});
