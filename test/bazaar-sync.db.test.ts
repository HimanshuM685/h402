// Bazaar import (apps/market/src/discovery.ts). Needs DATABASE_URL; uses a fake facilitator Bazaar.
// Leaves the database as it found it: test rows and their outbox events are deleted, other Bazaar rows restored.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import express from "express";

const hasDb = !!process.env.DATABASE_URL;
const OURS = "https://ours.bazaar-test.example/search";
const THEIRS = "https://theirs.bazaar-test.example/quote";
const OTHER = "https://other.bazaar-test.example/x";
let items: any[] = [];
let partialResults = false;
let hits = 0;
let server: any;
let saved: any[] = [];
let D: typeof import("../apps/market/src/discovery.ts");
let sql: typeof import("../packages/shared/src/db.ts").sql;

const item = (resource: string, amount: string, method = "POST") => ({
  resource, type: "http", x402Version: 2, serviceName: "Quote", description: "a quote",
  accepts: [{ scheme: "exact", network: "hedera:testnet", asset: "0.0.429274", amount, payTo: "0.0.7007" }],
  extensions: { bazaar: { info: { input: { method, body: { q: "x" } } }, schema: { properties: { input: { properties: { body: { type: "object" } } } } } } },
});
const row = async (url: string) => (await sql`SELECT * FROM listings WHERE url = ${url}`)[0];
const sync = () => D.syncBazaar({ retireAfterMs: 0 });

describe.skipIf(!hasDb)("bazaar sync (db)", () => {
  beforeAll(async () => {
    const app = express();
    app.get("/discovery/resources", (_q, r) => { hits++; r.json({ items, pagination: { total: items.length }, partialResults }); });
    server = app.listen(0);
    await new Promise(r => server.once("listening", r));
    process.env.FACILITATOR_URL = `http://127.0.0.1:${server.address().port}`;
    const db = await import("../packages/shared/src/db.ts");
    sql = db.sql;
    await db.applySchema();
    D = await import("../apps/market/src/discovery.ts");
    saved = await sql`SELECT id, status, version FROM listings WHERE source = 'bazaar' AND url NOT LIKE '%bazaar-test.example%'`;
    // An h402-verified listing on the same URL as a Bazaar entry must never be overwritten.
    const [m] = await sql`INSERT INTO merchants (name, base_url, challenge, token_hash) VALUES ('ours', 'https://ours.bazaar-test.example', 'c', 'bazaar-test-ours') RETURNING id`;
    await sql`INSERT INTO listings (merchant_id, method, url, price_atomic, pay_to, status, version) VALUES (${m.id}, 'POST', ${OURS}, 10000, '0.0.1001', 'active', 3)`;
  });
  afterAll(async () => {
    if (!sql) return;
    await sql`DELETE FROM outbox WHERE payload->>'listingId' IN (SELECT id::text FROM listings WHERE url LIKE '%bazaar-test.example%')`;
    await sql`DELETE FROM listings WHERE url LIKE '%bazaar-test.example%'`;
    await sql`DELETE FROM merchants WHERE base_url LIKE '%bazaar-test.example'`;
    for (const r of saved) await sql`UPDATE listings SET status = ${r.status}, version = ${r.version} WHERE id = ${r.id}`;
    server?.close();
    await sql.end();
  });

  it("parses only safe, payable entries", () => {
    expect(D.parseBazaarItem(item(THEIRS, "1"))).toMatchObject({ url: THEIRS, method: "POST", amount: "1" });
    for (const bad of ["https://10.0.0.5/admin", "https://localhost/x", "https://u:p@theirs.bazaar-test.example/x", "https://svc.internal/x"]) {
      expect(D.parseBazaarItem(item(bad, "1"))).toBeUndefined();
    }
    expect(D.parseBazaarItem(item(THEIRS, "9999999999999999999"))).toBeUndefined(); // above bigint
    const broken = item(THEIRS, "1");
    broken.extensions.bazaar.schema.properties.input.properties.body = { type: "foo" } as any; // ajv cannot compile
    expect(D.parseBazaarItem(broken)).toBeUndefined();
    expect(D.parseBazaarItem({ ...item(THEIRS, "1"), description: "a\u0000b" })?.description).toBe("a b");
  });

  it("imports new endpoints, leaves h402 listings alone, and keeps one row per URL", async () => {
    items = [item(OURS, "1"), item(THEIRS, "20000"), item(THEIRS, "50000", "GET")];
    const r = await sync();
    expect(r).toMatchObject({ seen: 2, failed: 0 });
    const theirs = await row(THEIRS);
    expect(theirs).toMatchObject({ source: "bazaar", status: "active", pay_to: "0.0.7007", version: 1, method: "POST" });
    expect(String(theirs.price_atomic)).toBe("20000");
    expect(await row(OURS)).toMatchObject({ source: "h402", pay_to: "0.0.1001", version: 3 });
    expect(await sync()).toMatchObject({ skipped: true }); // unchanged Bazaar: no database work at all (Neon can sleep)
    expect((await row(THEIRS)).version).toBe(1);           // and the duplicate URL never flips the row
  });

  it("bumps the version only on changed terms; retires only after a complete read", async () => {
    items = [item(THEIRS, "30000")];
    await sync();
    expect(await row(THEIRS)).toMatchObject({ version: 2, status: "active" });
    items = [item(OTHER, "1")];
    partialResults = true;
    await sync();
    expect((await row(THEIRS)).status).toBe("active"); // partial read retires nothing
    items = [];
    partialResults = false;
    await sync();
    expect((await row(THEIRS)).status).toBe("active"); // an empty Bazaar (facilitator restart) retires nothing
    items = [item(OTHER, "1")];
    await sync();
    expect(await row(THEIRS)).toMatchObject({ version: 3, status: "disabled" });
    const events = await sql`SELECT payload->>'type' AS t, payload->>'source' AS s FROM outbox
      WHERE payload->>'listingId' = ${String((await row(THEIRS)).id)} ORDER BY created_at`;
    expect(events.map(e => e.t)).toEqual(["listing.published", "listing.updated", "listing.disabled"]);
    expect(events.every(e => e.s === "bazaar")).toBe(true);
    expect((await row(OURS)).status).toBe("active");
  });

  it("refreshBazaar runs in the background at most once per TTL", async () => {
    hits = 0;
    D.refreshBazaar();
    D.refreshBazaar();
    for (let i = 0; i < 50 && hits === 0; i++) await new Promise(r => setTimeout(r, 20));
    await new Promise(r => setTimeout(r, 100));
    expect(hits).toBe(1);
  });
});
