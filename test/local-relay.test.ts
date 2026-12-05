import { expect, it, vi } from "vitest";
import express from "express";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { PrivateKey } from "@hiero-ledger/sdk";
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
  let calls = 0, settlements = 0, allowVerify = true, healthy = true;
  laptop.get("/health", (_req, res) => res.sendStatus(healthy ? 204 : 503));
  laptop.post("/export", (req, res) => {
    calls++;
    expect(req.headers["payment-signature"]).toBeUndefined();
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
  const { prepareShare, publishShare, getShare, changeShare } = await import("../apps/market/src/local-shares.ts");
  const { searchListings } = await import("../apps/market/src/catalog.ts");
  const { getOrCreateProfile, walletIssuer, callService } = await import("../apps/market/src/signer.ts");
  const { httpClientFor, fetchQuote, signQuote, sendSigned } = await import("../packages/shared/src/x402buy.ts");
  const { sql, applySchema } = await import("../packages/shared/src/db.ts");
  const { sha256 } = await import("../packages/shared/src/canon.ts");
  await applySchema();
  const supported = { kinds: [{ x402Version: 2, scheme: "exact", network: "hedera:testnet", extra: { feePayer: "0.0.9510357" } }], extensions: ["bazaar"], signers: {} };
  app.get("/supported", (_, res) => res.json(supported));
  mountLocalRelay(app, {
    getSupported: async () => supported,
    verify: async () => ({ isValid: allowVerify, payer: "0.0.1001" }),
    settle: async () => { settlements++; return { success: true, transaction: "mock", network: "hedera:testnet" }; },
  } as any);
  const profile = await getOrCreateProfile(walletIssuer, "hedera:testnet:0.0." + Date.now());
  const config = { port, path: "/export", payout: "owner", name: "Export", description: "Echo input", example: { text: "demo" } };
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
    expect((await publishShare(profile, id)).publication).toBe("active");
    expect(calls).toBe(1);
    const buyer = httpClientFor("0.0.1001", PrivateKey.generateECDSA());
    const quote = await fetchQuote(buyer, url, "POST", {});
    expect(calls).toBe(1);
    const sign = () => signQuote(buyer, quote, quote.accepts[0]);
    const signed = await sign();
    const buy = (text = "ok", payment = signed) => sendSigned(buyer, url, "POST", { text }, payment);
    allowVerify = false;
    expect((await buy()).status).toBe(402);
    allowVerify = true;
    expect((await buy()).result).toEqual({ exported: "ok" });
    expect((await buy()).status).toBe(409);
    expect((await buy("fail", await sign())).status).toBe(502);
    expect(settlements).toBe(2);
    expect(calls).toBe(3);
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
    expect(calls).toBe(3);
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
}, 60000);
