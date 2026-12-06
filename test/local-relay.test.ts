import { expect, it, vi } from "vitest";
import express from "express";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { PrivateKey } from "@hiero-ledger/sdk";
import { extractTransactionFromPayload, inspectHederaTransaction } from "@x402/hedera";
import { settings } from "../apps/market/public/local-connector.mjs";
import { availability, relayInstance } from "../apps/market/src/local-status.ts";

it("pins the local target and expires stale or restarted relay connections", () => {
  for (const bad of ["//other", "/../admin", "/a?q=1", "/%2Fadmin", "/a#b", "https://evil.com", "/health"]) {
    expect(() => settings(["https://example.org", randomUUID(), "8080", bad, "/health"])).toThrow();
  }
  const row = { paused: false, healthy: true, expires_at: new Date(100000), last_online: new Date(1000), relay_instance: relayInstance };
  expect(availability(row, 2000)).toBe("online");
  expect(availability(row, 31000)).toBe("offline");
  expect(availability({ ...row, relay_instance: "old" }, 2000)).toBe("offline");
  expect(availability(row, 100000)).toBe("paused");
});

it.skipIf(!process.env.DATABASE_URL)("pairs a real connector, verifies, buys, blocks replays and reconnects without relisting", async () => {
  const home = await mkdtemp(join(tmpdir(), "local-relay-"));
  const app = express(), laptop = express();
  app.use(express.json());
  laptop.use(express.json());
  let calls = 0, settlements = 0, allowVerify = true, healthy = true, x402 = false;
  laptop.get("/health", (_req, res) => res.sendStatus(healthy ? 204 : 503));
  // The seller's own API: an ordinary @market/merchant x402 route using the facilitator.
  const supported = { kinds: [{ x402Version: 2, scheme: "exact", network: "hedera:testnet", extra: { feePayer: "0.0.9510357" } }], extensions: ["bazaar"], signers: {} };
  let paid: express.Router;
  laptop.use((req, res, next) => x402 ? paid(req, res, next) : next());
  laptop.post("/export", async (req, res) => {
    calls++;
    if (x402) expect(req.headers["payment-signature"]).toMatch(/^[A-Za-z0-9+/=]+$/);
    // Exercise activation past the old execution deadline and the offline heartbeat threshold.
    if (req.body.text === "demo") await sleep(35_000);
    if (req.body.text === "fail") res.redirect("/private");
    else res.json({ exported: req.body.text });
  });
  laptop.all("/private", () => { throw new Error("Forbidden"); });
  const server = app.listen(0, "127.0.0.1"), local = laptop.listen(0, "127.0.0.1");
  await Promise.all([once(server, "listening"), once(local, "listening")]);
  const origin = "http://127.0.0.1:" + (server.address() as any).port;
  const port = (local.address() as any).port;
  vi.stubEnv("PUBLIC_URL", origin);
  vi.stubEnv("FACILITATOR_URL", origin);
  vi.stubEnv("EXTRA_FACILITATOR_URLS", "");
  vi.stubEnv("TESTBUYER_ID", "0.0.1001");
  vi.stubEnv("TESTBUYER_KEY", PrivateKey.generateECDSA().toStringRaw());
  const { mountLocalRelay } = await import("../apps/market/src/local-relay.ts");
  const { marketRoutes } = await import("../packages/merchant/src/index.ts");
  paid = marketRoutes({ payTo: "0.0.7777", facilitator: {
    getSupported: async () => supported,
    verify: async () => ({ isValid: allowVerify, payer: "0.0.1001" }),
    settle: async (payment: { payload: Parameters<typeof extractTransactionFromPayload>[0] }) => {
      settlements++;
      const transfer = inspectHederaTransaction(extractTransactionFromPayload(payment.payload));
      return { success: true, transaction: transfer.transactionId, network: "hedera:testnet" };
    },
  } as any, routes: { "POST /export": { name: "CSV Export", description: "Echo input", price: "$0.01",
    input: { text: "demo" }, inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
    outputExample: { exported: "demo" } } } });
  const { prepareShare, publishShare, getShare, changeShare } = await import("../apps/market/src/local-shares.ts");
  const { searchListings } = await import("../apps/market/src/catalog.ts");
  const { getOrCreateProfile, walletIssuer, callService } = await import("../apps/market/src/signer.ts");
  const { httpClientFor, fetchQuote, signQuote, sendSigned } = await import("../packages/shared/src/x402buy.ts");
  const { sql, applySchema } = await import("../packages/shared/src/db.ts");
  const { sha256 } = await import("../packages/shared/src/canon.ts");
  await applySchema();
  app.get("/supported", (_, res) => res.json(supported));
  mountLocalRelay(app);
  const profile = await getOrCreateProfile(walletIssuer, "hedera:testnet:0.0." + Date.now());
  const config = { port, path: "/export", name: "Laptop Tools" };
  const draft = await prepareShare(profile, config);
  const { id, url, serviceId } = draft;
  const start = () => spawn(process.execPath, ["apps/market/public/local-connector.mjs", origin, id, String(port), "/export", "/health"],
    { env: { ...process.env, HOME: home, USERPROFILE: home } });
  let child = start(), log = "";
  child.stdout.on("data", s => log += s);
  const waitOnline = () => vi.waitFor(async () => expect(availability(await getShare(id))).toBe("online"), { timeout: 9000 });
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const exit = once(child, "exit");
      child.kill();
      await exit;
    }
  };
  try {
    expect((await prepareShare(profile, config)).id).toBe(id);
    expect(url).toBe(origin + "/share/" + id);
    await expect(publishShare(profile, id)).rejects.toThrow();
    await vi.waitFor(() => expect(log).toMatch(/fingerprint: [0-9a-f]{64}/));
    const fingerprint = log.match(/fingerprint: ([0-9a-f]{64})/)![1];
    const session = randomUUID();
    await sql`INSERT INTO mcp_owner_sessions(session_hash,profile_id,expires_at) VALUES (${sha256(session)},${profile.id},now()+interval '5 minutes')`;
    const pair = (cookie: string, from: string) => fetch(origin + "/agent/shares/" + id, {
      method: "POST", headers: { origin: from, cookie, "content-type": "application/json" },
      body: JSON.stringify({ action: "pair", fingerprint }),
    });
    expect((await pair("", origin)).status).toBe(401);
    expect((await pair("h402_owner=" + session, "https://other.example")).status).toBe(403);
    expect((await pair("h402_owner=" + session, origin)).status).toBe(200);
    await expect(changeShare({ ...profile, id: "-1" }, id, { action: "pause" })).rejects.toThrow();
    await waitOnline();
    // A plain JSON API is not an x402 endpoint, so it cannot be listed.
    await expect(publishShare(profile, id)).rejects.toThrow(/expected 402/);
    expect(calls).toBe(1);
    await sql`UPDATE local_shares SET last_test = NULL WHERE id = ${id}`;
    x402 = true;
    const listed = await publishShare(profile, id);
    expect(listed).toMatchObject({ publication: "active", terms: { name: "CSV Export", priceUsd: 0.01, payTo: "0.0.7777" } });
    expect(settlements).toBe(1);
    expect(calls).toBe(2);
    const buyer = httpClientFor("0.0.1001", PrivateKey.generateECDSA());
    const quote = await fetchQuote(buyer, url, "POST", {});
    expect(quote.resource.url).toBe(url);
    expect(quote.accepts[0]).toMatchObject({ payTo: "0.0.7777", amount: "10000", network: "hedera:testnet" });
    expect(calls).toBe(2);
    const sign = () => signQuote(buyer, quote, quote.accepts[0]);
    const signed = await sign();
    const buy = (text = "ok", payment = signed) => sendSigned(buyer, url, "POST", { text }, payment);
    allowVerify = false;
    expect((await buy("ok", await sign())).status).toBe(402);
    allowVerify = true;
    const bought = await buy();
    expect(bought.result).toEqual({ exported: "ok" });
    expect(bought.settle?.success).toBe(true);
    await vi.waitFor(async () => {
      const [claim] = await sql`SELECT settlement_reported_at FROM local_payment_claims WHERE payment_key = ${signed.tx.transactionId}`;
      expect(claim?.settlement_reported_at).toBeInstanceOf(Date);
    });
    expect((await buy()).status).toBe(409);
    // A lost response is replayed by the seller's SDK through the relay instead of being sold twice.
    const keyed = { "content-type": "application/json", "Idempotency-Key": "relay-retry-job-0001" };
    const once = JSON.stringify({ text: "once" });
    const keyedBuy = await fetch(url, { method: "POST", body: once,
      headers: { ...keyed, ...buyer.encodePaymentSignatureHeader((await sign()).payload) } });
    expect(keyedBuy.status).toBe(200);
    const settled = settlements;
    const replay = await fetch(url, { method: "POST", headers: keyed, body: once });
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual({ exported: "once" });
    expect(replay.headers.get("payment-response")).toBe(keyedBuy.headers.get("payment-response"));
    expect(settlements).toBe(settled);
    expect((await buy("fail", await sign())).status).toBe(502);
    expect(calls).toBe(5);
    healthy = false;
    await vi.waitFor(async () => expect(availability(await getShare(id))).toBe("offline"), { timeout: 14000 });
    expect((await fetch(url, { method: "POST" })).status).toBe(503);
    healthy = true;
    await vi.waitFor(async () => expect(availability(await getShare(id))).toBe("online"), { timeout: 14000 });
    await stop();
    expect((await fetch(url, { method: "POST" })).status).toBe(503);
    await expect(callService(profile, serviceId, { text: "new" }, 0.01)).rejects.toThrow(/offline/);
    expect((await searchListings(id))[0].local?.status).toBe("offline");
    child = start();
    await waitOnline();
    expect(await publishShare(profile, id)).toMatchObject({ serviceId, url, publication: "active" });
    expect(calls).toBe(5);
    await changeShare(profile, id, { action: "pause" });
    expect((await fetch(url, { method: "POST" })).status).toBe(503);
    await changeShare(profile, id, { action: "resume" });
    await waitOnline();
    await changeShare(profile, id, { action: "revoke" });
    expect((await getShare(id)).device_hash).toBeNull();
    expect((await fetch(url, { method: "POST" })).status).toBe(503);
  } finally {
    await stop();
    await rm(home, { recursive: true });
    server.close(); local.close();
    await sql`DELETE FROM local_payment_claims WHERE share_id = ${id}`;
    await sql`DELETE FROM local_shares WHERE id = ${id}`;
    await sql`DELETE FROM outbox WHERE payload->>'listingId' = ${serviceId}`;
    const [l] = await sql`DELETE FROM listings WHERE id = ${serviceId} RETURNING merchant_id`;
    await sql`DELETE FROM merchants WHERE id = ${l.merchant_id}`;
    await sql`DELETE FROM budgets WHERE profile_id = ${profile.id}`;
    await sql`DELETE FROM profiles WHERE id = ${profile.id}`;
    await sql.end();
    vi.unstubAllEnvs();
  }
}, 100_000);
