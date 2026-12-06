import { createHash, randomBytes } from "node:crypto";
import type { Server } from "node:http";
import { proto } from "@hiero-ledger/proto";
import { PrivateKey, TokenAssociateTransaction, Transaction } from "@hiero-ledger/sdk";
import { inspectHederaTransaction } from "@x402/hedera";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import express from "express";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { verifyWalletMessage, walletChallenge } from "../apps/market/src/wallet-proof.ts";
import { agentIdentity } from "../packages/shared/src/uaid.ts";
import { HCS_MAX_ATTEMPTS } from "../packages/shared/src/events.ts";

it("derives a stable HCS-14 AID from the canonical Hedera account fields", () => {
  expect(agentIdentity("0.0.8001").uaid).toBe(
    "uaid:aid:2QJP7J32Z9PXqdZNvBMJwkDwHjrBfmZ3iJ6pUMPoLqnEvGecSGZZDV3arxNsQZZzHF;uid=0.0.8001;registry=h402;proto=mcp;nativeId=hedera:testnet:0.0.8001",
  );
  expect(agentIdentity("0.0.8002").uaid.split(";")[0]).not.toBe(agentIdentity("0.0.8001").uaid.split(";")[0]);
});

const mirrorKey = (key: PrivateKey, type: "ED25519" | "ECDSA_SECP256K1") => ({ _type: type, key: key.publicKey.toStringRaw() });
function proof(key: PrivateKey, message: string, type: "ED25519" | "ECDSA_SECP256K1") {
  const signature = key.sign(Buffer.from(`\x19Hedera Signed Message:\n${Buffer.byteLength(message)}${message}`));
  return Buffer.from(proto.SignatureMap.encode({
    sigPair: [type === "ED25519" ? { ed25519: signature } : { ECDSASecp256k1: signature }],
  }).finish()).toString("base64");
}

it.each(["ED25519", "ECDSA_SECP256K1"] as const)("verifies a Hedera %s message only for the signed challenge and key", type => {
  const key = type === "ED25519" ? PrivateKey.generateED25519() : PrivateKey.generateECDSA();
  const other = type === "ED25519" ? PrivateKey.generateED25519() : PrivateKey.generateECDSA();
  const message = walletChallenge("https://h402.example", "test-nonce", "0.0.1234", new Date(), "https://client.example/callback");
  const signatureMap = proof(key, message, type);
  expect(verifyWalletMessage(mirrorKey(key, type), message, signatureMap)).toBe(true);
  expect(verifyWalletMessage(mirrorKey(key, type), message + "another origin", signatureMap)).toBe(false);
  expect(verifyWalletMessage(mirrorKey(other, type), message, signatureMap)).toBe(false);
  expect(verifyWalletMessage({ _type: "ProtobufEncoded", key: "00" }, message, signatureMap)).toBe(false);
});

describe.skipIf(!process.env.DATABASE_URL)("wallet authorization and remote MCP (db)", () => {
  const wallet = PrivateKey.generateED25519();
  const account = `0.0.${Date.now()}`;
  const identityAccount = `0.0.${Date.now() + 1}`;
  const earningsAccount = `0.0.${Date.now() + 2}`;
  const outsideBuyer = `0.0.${Date.now() + 3}`;
  const facilitator = "0.0.2442";
  const earningsSeconds = Math.floor(Date.now() / 1000) - 20;
  const payout = "0.0.8002";
  const secondPayout = "0.0.8004";
  const logQueries: string[] = [];
  const identityTopic = "0.0.9550";
  const nativeFetch = globalThis.fetch;
  let server: Server;
  let base: string;
  let sql: typeof import("../packages/shared/src/db.ts").sql;
  const clientIds: string[] = [];
  const confirmedTransactions = new Set<string>();

  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>(resolve => server.once("listening", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    vi.stubEnv("PUBLIC_URL", base);
    vi.stubEnv("WALLETCONNECT_PROJECT_ID", "test-project");
    vi.stubEnv("MASTER_KEY", randomBytes(32).toString("hex"));
    vi.stubEnv("OPERATOR_ID", "0.0.3001");
    vi.stubEnv("OPERATOR_KEY", PrivateKey.generateECDSA().toStringRaw());
    vi.stubEnv("FACILITATOR_URL", "https://facilitator.example");
    vi.stubEnv("EXTRA_FACILITATOR_URLS", "");
    vi.stubEnv("TESTBUYER_ID", "0.0.3002");
    vi.stubEnv("HBAR_USD", "0.2");
    vi.stubEnv("HCS_TOPIC_ID", identityTopic);
    vi.resetModules();
    vi.stubGlobal("fetch", ((url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url) === "https://facilitator.example/supported") {
        return Promise.resolve(Response.json({ kinds: [{ extra: { feePayer: facilitator } }] }));
      }
      if (String(url).startsWith("https://facilitator.example/api/logs?")) {
        const query = new URL(String(url)).searchParams;
        logQueries.push(query.toString());
        const row = (index: number, payer: string, payTo: string, amount: string) => ({
          kind: "settle", ok: true, network: "hedera:testnet", asset: "0.0.429274", payer, pay_to: payTo,
          amount, tx_hash: `${facilitator}@${earningsSeconds}.00000000${index}`,
          created_at: new Date((earningsSeconds + index) * 1000).toISOString(),
        });
        const sale = row(6, outsideBuyer, payout, "50000");
        if (query.get("payTo") === payout) {
          if (query.get("before") === "older") return Promise.resolve(Response.json({ rows: [
            { ...sale, tx_hash: `${facilitator}-${earningsSeconds}-000000006` },
            row(3, "0.0.3002", payout, "10000"),
          ] }));
          return Promise.resolve(Response.json({ rows: [
            { ...row(9, account, payout, "1000000"), kind: "funding" },
            { ...row(8, outsideBuyer, payout, "180000"), kind: "verify" },
            { ...row(7, outsideBuyer, payout, "180000"), ok: false },
            sale,
            { ...row(5, outsideBuyer, payout, "100000"), asset: "HBAR" },
            row(4, outsideBuyer, secondPayout, "50000"),
          ], nextBefore: "older" }));
        }
        if (query.get("payer") === payout) return Promise.resolve(Response.json({ rows: [
          row(2, payout, "0.0.8003", "30000"), row(1, payout, payout, "50000"),
        ] }));
        if (query.get("payTo") === secondPayout || query.get("payer") === secondPayout) {
          return Promise.resolve(Response.json({ rows: [] }));
        }
        return Promise.resolve(new Response(null, { status: 400 }));
      }
      if (String(url).startsWith(`https://testnet.mirrornode.hedera.com/api/v1/transactions?account.id=${earningsAccount}&`)) {
        const seconds = earningsSeconds;
        const transaction = (index: number, payer: string, counterparty: string, amount: number, fee = 0, result = "SUCCESS") => ({
          transaction_id: `${payer}-${seconds}-${String(index).padStart(9, "0")}`,
          consensus_timestamp: `${seconds + index}.000000000`, result, charged_tx_fee: fee,
          token_transfers: [{ account: earningsAccount, amount, token_id: "0.0.429274" },
            { account: counterparty, amount: -amount, token_id: "0.0.429274" }],
        });
        return Promise.resolve(Response.json({ transactions: [
          transaction(8, facilitator, "0.0.8998", 10_000),
          transaction(7, facilitator, "0.0.8999", 90_000), // a direct sale using the same wallet, outside the relay
          transaction(6, earningsAccount, "0.0.8003", 0, 1_000_000, "FAIL_INVALID"),
          transaction(5, facilitator, outsideBuyer, 50_000),
          transaction(4, facilitator, "0.0.8002", -30_000),
          transaction(3, facilitator, "0.0.3002", 50_000),
          transaction(2, facilitator, account, 21_000),
          transaction(1, account, account, 1_000_000),
        ] }));
      }
      if (String(url) === `https://testnet.mirrornode.hedera.com/api/v1/accounts/${account}`) {
        return Promise.resolve(Response.json({ account, deleted: false, key: mirrorKey(wallet, "ED25519") }));
      }
      if (String(url).startsWith("https://testnet.mirrornode.hedera.com/api/v1/accounts/0.0.8001/tokens?")) {
        return Promise.resolve(Response.json({ tokens: [{ token_id: "0.0.429274", balance: 900000 }] }));
      }
      if (String(url) === "https://testnet.mirrornode.hedera.com/api/v1/tokens/0.0.7777") {
        return Promise.resolve(Response.json({ token_id: "0.0.7777", symbol: "TEST", decimals: "3", type: "FUNGIBLE_COMMON", deleted: false }));
      }
      if (String(url).startsWith("https://testnet.mirrornode.hedera.com/api/v1/transactions/")) {
        const id = String(url).split("/").at(-1)!;
        return Promise.resolve(confirmedTransactions.has(id)
          ? Response.json({ transactions: [{ result: "SUCCESS" }] }) : new Response(null, { status: 404 }));
      }
      if (String(url) === "https://facilitator.example/discovery/search?network=hedera%3Atestnet&limit=10&query=hello") {
        const offer = { network: "hedera:testnet", scheme: "exact", asset: "0.0.429274", amount: "10000", payTo: "0.0.9001" };
        return Promise.resolve(Response.json({ resources: [{
          resource: "https://example.com/hello", method: "GET", accepts: [offer, { ...offer, network: "hedera:mainnet" }],
        }] }));
      }
      return nativeFetch(url, init);
    }) as typeof fetch);
    const db = await import("../packages/shared/src/db.ts");
    sql = db.sql;
    await db.applySchema();
    (await import("../apps/market/src/agent.ts")).mountAgentPages(app);
    (await import("../apps/market/src/identity.ts")).mountIdentityResolver(app);
    (await import("../apps/market/src/local-agents.ts")).mountLocalAgents(app);
    (await import("../apps/market/src/oauth.ts")).mountOAuth(app);
    (await import("../apps/market/src/mcp.ts")).mountMcp(app);
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    server?.close();
    if (!sql) return;
    try {
      await sql`DELETE FROM outbox WHERE payload->>'uaid' = ${agentIdentity(identityAccount).uaid}`;
      await sql`DELETE FROM agent_costs WHERE account_id = ${earningsAccount}`;
      await sql`DELETE FROM counterparties WHERE account_id = ${outsideBuyer}`;
      const [profile] = await sql`SELECT profile_id FROM wallet_identities WHERE account = ${"hedera:testnet:" + account}`;
      if (profile) {
        await sql`DELETE FROM purchases WHERE profile_id = ${profile.profile_id}`;
        await sql`DELETE FROM budgets WHERE profile_id = ${profile.profile_id}`;
        await sql`DELETE FROM wallet_keys WHERE profile_id = ${profile.profile_id}`;
        await sql`DELETE FROM local_payment_claims WHERE share_id IN (SELECT id FROM local_shares WHERE profile_id = ${profile.profile_id})`;
        const shares = await sql`DELETE FROM local_shares WHERE profile_id = ${profile.profile_id} RETURNING listing_id`;
        const merchantIds = new Set<string>();
        for (const share of shares) {
          const [listing] = await sql`DELETE FROM listings WHERE id = ${share.listing_id} RETURNING merchant_id`;
          merchantIds.add(listing.merchant_id);
        }
        if (merchantIds.size) {
          await sql`DELETE FROM merchants WHERE id = ANY(${[...merchantIds]})`;
        }
        await sql`DELETE FROM profiles WHERE id = ${profile.profile_id}`;
      }
      await sql`DELETE FROM listings WHERE url = ${"https://merchant.test/" + account}`;
      await sql`DELETE FROM merchants WHERE token_hash = ${account}`;
      if (clientIds.length) await sql`DELETE FROM mcp_oauth_clients WHERE id = ANY(${clientIds})`;
    } finally {
      await sql.end();
    }
  });

  const get = (path: string, init?: RequestInit) => fetch(base + path, init);
  const post = (path: string, body: object, cookie?: string, origin = base) =>
    get(path, { method: "POST", headers: { "Content-Type": "application/json", Origin: origin, ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify(body) });

  async function connect(name: string, callback: string, clientMethod: "none" | "client_secret_post") {
    const redirectUris = name === "Cursor test" ? [callback, "cursor://anysphere.cursor-mcp/oauth/callback"] : [callback];
    const registration = await post("/register", { client_name: name, redirect_uris: redirectUris,
      grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: clientMethod });
    expect(registration.status).toBe(201);
    const client = await registration.json();
    clientIds.push(client.client_id);
    const verifier = randomBytes(32).toString("base64url");
    const parameters = new URLSearchParams({
      client_id: client.client_id, response_type: "code", redirect_uri: callback, state: name,
      code_challenge_method: "S256", code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      resource: base + "/mcp",
    });
    const login = await get(`/authorize?${parameters}`, { redirect: "manual" });
    expect(login.status).toBe(200);
    const cookie = login.headers.getSetCookie()[0].split(";")[0];
    const html = await login.text();
    const id = html.match(/data-login="([^"]+)"/)![1];
    expect((await post("/agent/login/challenge", { id, account }, cookie, "https://other.example")).status).toBe(403);
    const { message } = await (await post("/agent/login/challenge", { id, account }, cookie)).json();
    const body = { id, account, signatureMap: proof(wallet, message, "ED25519") };
    expect((await post("/agent/login/complete", body)).status).toBe(400);
    expect((await post("/agent/login/complete", { ...body, signatureMap: proof(wallet, "other challenge", "ED25519") }, cookie)).status).toBe(401);
    const completed = await post("/agent/login/complete", body, cookie);
    expect(completed.status).toBe(200);
    expect((await post("/agent/login/complete", body, cookie)).status).toBe(400);
    const ownerCookie = completed.headers.getSetCookie().find(c => c.startsWith("h402_owner="))!.split(";")[0];
    const redirect = new URL((await completed.json()).redirectTo);
    expect(redirect.searchParams.get("state")).toBe(name);
    const trade = (codeVerifier: string, resource = base + "/mcp") => get("/token", {
      method: "POST", body: new URLSearchParams({
        grant_type: "authorization_code", client_id: client.client_id,
        ...(client.client_secret ? { client_secret: client.client_secret } : {}),
        code: redirect.searchParams.get("code")!, code_verifier: codeVerifier, redirect_uri: callback, resource,
      }),
    });
    expect((await trade(randomBytes(32).toString("base64url"))).status).toBe(400);
    expect((await trade(verifier, "https://unrelated.example/mcp")).status).toBe(400);
    const exchanged = await trade(verifier);
    expect(exchanged.status).toBe(200);
    expect((await trade(verifier)).status).toBe(400);
    return { ...await exchanged.json(), ownerCookie, client };
  }

  async function mcp(token: string) {
    const client = new Client({ name: "h402 integration test", version: "1" });
    await client.connect(new StreamableHTTPClientTransport(new URL(base + "/mcp"), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }));
    return client;
  }

  const toolJson = async (client: Client, name: string, args = {}) => {
    const value = await client.callTool({ name, arguments: args });
    return JSON.parse((value.content as { text: string }[])[0].text);
  };

  it("reconnects a wallet across clients, keeps policy owner-only, and serves bundled docs", async () => {
    const unauthorized = await get("/mcp", { method: "POST" });
    expect(unauthorized.status).toBe(401);
    expect(unauthorized.headers.get("www-authenticate")).toContain("/.well-known/oauth-protected-resource/mcp");
    const discovery = await (await get("/.well-known/oauth-protected-resource/mcp")).json();
    expect(discovery.resource).toBe(base + "/mcp");

    const first = await connect("Cursor test", "http://localhost:8787/callback", "none");
    const firstClient = await mcp(first.access_token);
    const [profile] = await sql`SELECT profile_id FROM wallet_identities WHERE account = ${"hedera:testnet:" + account}`;
    await sql`UPDATE profiles SET wallet_state = 'ready', hedera_account = '0.0.8001' WHERE id = ${profile.profile_id}`;

    expect(await toolJson(firstClient, "wallet_status")).toMatchObject({ accountId: "0.0.8001", balanceUsd: 0.9, budget: { limitUsd: 0 } });
    expect((await post("/agent/budget", { limitUsd: 2 })).status).toBe(401);
    expect((await post("/agent/budget", { limitUsd: 1.25 }, first.ownerCookie)).status).toBe(200);
    const [merchant] = await sql`INSERT INTO merchants (name, base_url, challenge, token_hash)
      VALUES ('Wallet test', 'https://merchant.test', 'test', ${account}) RETURNING id`;
    const [listing] = await sql`INSERT INTO listings (merchant_id, method, url, price_atomic, pay_to, status)
      VALUES (${merchant.id}, 'POST', ${"https://merchant.test/" + account}, 10000, '0.0.9001', 'active') RETURNING id`;
    const serviceId = String(listing.id);
    const call = () => toolJson(firstClient, "call_service", { service_id: serviceId, input: {}, max_price: 0.01 });
    expect(await toolJson(firstClient, "get_spending_policy")).toMatchObject({ blocked: [] });
    expect((await post("/agent/block", { id: serviceId, blocked: true })).status).toBe(401);
    expect((await post("/agent/block", { id: serviceId, blocked: true }, first.ownerCookie)).status).toBe(200);
    expect(await toolJson(firstClient, "get_spending_policy")).toMatchObject({ blocked: [{ serviceId }] });
    expect(await call()).toMatchObject({ error: "endpoint_blocked" });
    expect((await post("/agent/block", { id: serviceId, blocked: false }, first.ownerCookie)).status).toBe(200);
    expect(await toolJson(firstClient, "get_spending_policy")).toMatchObject({ blocked: [] });

    await sql`INSERT INTO purchases (id, profile_id, listing_id, amount, state, receipt)
      VALUES (${"receipt-" + account}, ${profile.profile_id}, ${listing.id}, 10000, 'settled',
        ${sql.json({ amountUsd: 0.01, transactionId: "0.0.8001@100.123", hashscanUrl: "https://hashscan.io/testnet/transaction/0.0.8001@100.123" })})`;
    await sql`UPDATE budgets SET spent = 10000 WHERE profile_id = ${profile.profile_id}`;

    const second = await connect("Claude Code test", "https://client.example/return", "client_secret_post");
    const secondClient = await mcp(second.access_token);
    expect(await toolJson(secondClient, "wallet_status")).toEqual(await toolJson(firstClient, "wallet_status"));
    expect(await toolJson(secondClient, "wallet_status")).toMatchObject({ budget: { remainingUsd: 1.24 } });
    expect(await toolJson(secondClient, "recent_receipts", { limit: 1 })).toMatchObject([{ serviceId, receipt: { amountUsd: 0.01 } }]);
    expect(await toolJson(secondClient, "discover_facilitator_services", { query: "hello" })).toMatchObject({
      candidates: [{ url: "https://example.com/hello", priceUsd: 0.01, merchantAccount: "0.0.9001" }],
    });
    const draftShare = await toolJson(firstClient, "prepare_local_share", {
      name: "Exporter", port: 8080, path: "/export",
    });
    expect(draftShare).toMatchObject({ publication: "pending", paired: false, terms: null,
      config: { name: "Exporter", port: 8080, path: "/export", health_path: "/health" } });
    expect(await toolJson(secondClient, "local_shares")).toEqual([draftShare]);
    expect((await secondClient.callTool({ name: "publish_local_share", arguments: { id: draftShare.id } })).isError).toBe(true);
    // A local share is not a merchant: even when its payee has an ENS name, the listing never shows or uses it.
    // The always-on listing paid to the same account is the control: it does show the name.
    const localPayee = `0.0.7${String(Date.now()).slice(-7)}`;
    const ensLabel = "t" + localPayee.slice(4);
    const [{ listing_id: shareListing }] = await sql`SELECT listing_id FROM local_shares WHERE id = ${draftShare.id}`;
    try {
      await sql`UPDATE listings SET status = 'active', pay_to = ${localPayee}, price_atomic = 10000 WHERE id = ${shareListing}`;
      await sql`UPDATE listings SET pay_to = ${localPayee} WHERE id = ${listing.id}`;
      await sql`INSERT INTO ens_names (pay_to, label, name, merchant_id) VALUES (${localPayee}, ${ensLabel}, ${ensLabel + ".test.eth"}, ${merchant.id})`;
      const { searchListings } = await import("../apps/market/src/catalog.ts");
      const listed = await searchListings(localPayee);
      expect(listed.find(l => l.serviceId === String(shareListing))).toMatchObject({ ensName: null });
      expect(listed.find(l => l.serviceId === serviceId)).toMatchObject({ ensName: ensLabel + ".test.eth" });
      const { listingsOf } = await import("../apps/market/src/ens-agents.ts");
      expect((await listingsOf(localPayee)).map(r => r.id)).toEqual([serviceId]);
    } finally {
      await sql`DELETE FROM ens_names WHERE pay_to = ${localPayee}`;
      await sql`UPDATE listings SET status = 'pending', pay_to = NULL WHERE id = ${shareListing}`;
      await sql`UPDATE listings SET pay_to = '0.0.9001' WHERE id = ${listing.id}`;
    }
    expect(secondClient.getInstructions()).toContain("build_paid_agent");
    const resources = await secondClient.listResources();
    expect(resources.resources.map(r => r.uri)).toContain("h402://docs/v1/facilitator");
    const guide = await secondClient.readResource({ uri: "h402://docs/v1/facilitator" });
    expect(guide.contents[0].text).toContain("PAYMENT-SIGNATURE");
    const toolGuide = await secondClient.callTool({ name: "get_h402_docs", arguments: { topic: "facilitator" } });
    expect(toolGuide.content).toEqual([{ type: "text", text: guide.contents[0].text }]);
    const prompt = await secondClient.getPrompt({ name: "build_h402_endpoint" });
    expect(prompt.messages[0].content).toMatchObject({ type: "text", text: expect.stringContaining("/merchant/listings") });

    const refresh = (token: string) => get("/token", { method: "POST", body: new URLSearchParams({
      grant_type: "refresh_token", refresh_token: token, client_id: first.client.client_id,
    }) });
    const rotated = await refresh(first.refresh_token);
    expect(rotated.status).toBe(200);
    expect((await refresh(first.refresh_token)).status).toBe(400);
    const renewed = await rotated.json();
    const settings = await (await get("/agent/settings", { headers: { Cookie: second.ownerCookie } })).json();
    expect(settings.connections).toHaveLength(2);
    const old = settings.connections.find((c: { name: string }) => c.name === "Cursor test");
    expect((await post("/agent/revoke", { id: old.id }, second.ownerCookie)).status).toBe(200);
    expect((await get("/mcp", { headers: { Authorization: `Bearer ${renewed.access_token}` } })).status).toBe(401);
    expect(await toolJson(secondClient, "wallet_status")).toMatchObject({ accountId: "0.0.8001" });
    await firstClient.close();
    await secondClient.close();
  });

  it("publishes only an owner-approved identity and resolves it after the HCS receipt", async () => {
    const connected = await connect("Identity test", "https://client.example/identity", "none");
    const client = await mcp(connected.access_token);
    try {
      const [profile] = await sql`SELECT profile_id FROM wallet_identities WHERE account = ${"hedera:testnet:" + account}`;
      await sql`UPDATE profiles SET wallet_state = 'ready', hedera_account = ${identityAccount} WHERE id = ${profile.profile_id}`;
      const { uaid, data } = agentIdentity(identityAccount);
      const resolve = () => get(`/agents/${identityAccount}`);
      expect(await toolJson(client, "wallet_status")).toMatchObject({ identity: { uaid, publication: "private", publicUrl: null } });
      expect((await resolve()).status).toBe(404);
      expect((await post("/agent/identity", {})).status).toBe(401);
      expect((await post("/agent/identity", {}, connected.ownerCookie, "https://elsewhere.example")).status).toBe(403);

      const publish = () => post("/agent/identity", {}, connected.ownerCookie);
      const [first, second] = await Promise.all([publish(), publish()]);
      expect(first.status).toBe(200);
      expect(second.status).toBe(200);
      expect(await first.json()).toMatchObject({ uaid, publication: "pending", publicUrl: null });
      expect((await resolve()).status).toBe(404);
      const rows = await sql`SELECT event_id, payload FROM outbox WHERE payload->>'uaid' = ${uaid}`;
      expect(rows).toHaveLength(1);
      expect(rows[0].payload).toEqual({
        v: 1, type: "agent.identity.published", eventId: rows[0].event_id, ts: expect.any(String),
        uaid, accountId: identityAccount, topicId: identityTopic,
      });

      await sql`UPDATE outbox SET attempts = ${HCS_MAX_ATTEMPTS}, last_error = 'unavailable' WHERE event_id = ${rows[0].event_id}`;
      expect(await toolJson(client, "wallet_status")).toMatchObject({ identity: { uaid, publication: "failed" } });
      expect(await (await publish()).json()).toMatchObject({ uaid, publication: "pending" });
      expect(await sql`SELECT attempts, last_error FROM outbox WHERE event_id = ${rows[0].event_id}`)
        .toEqual([{ attempts: 0, last_error: null }]);

      // Represent the worker's consensus receipt without writing to Hedera from the test.
      await sql`UPDATE outbox SET seq = 42, published_at = now() WHERE event_id = ${rows[0].event_id}`;
      expect(await (await resolve()).json()).toEqual({
        id: uaid, resolved: true, accountId: identityAccount, agentData: data,
        service: [{ type: "MCPService", serviceEndpoint: `${base}/mcp` }],
        attestation: {
          topicId: identityTopic, sequence: "42", hashscanUrl: `https://hashscan.io/testnet/topic/${identityTopic}`,
          mirrorMessageUrl: `https://testnet.mirrornode.hedera.com/api/v1/topics/${identityTopic}/messages/42`,
        },
      });
      expect(await toolJson(client, "wallet_status")).toMatchObject({
        identity: { uaid, publication: "published", publicUrl: `${base}/agents/${identityAccount}` },
      });
      expect(await (await publish()).json()).toMatchObject({ uaid, publication: "published" });
    } finally { await client.close(); }
  });

  it("shows earnings to the owner and separates test sales and deposits from margin", async () => {
    expect((await get("/agent/earnings")).status).toBe(401);
    const { ownerCookie } = await connect("Earnings test", "https://client.example/earnings", "none");
    await sql`UPDATE profiles SET wallet_state = 'ready', hedera_account = ${earningsAccount}
      WHERE id = (SELECT profile_id FROM wallet_identities WHERE account = ${"hedera:testnet:" + account})`;
    await sql`INSERT INTO counterparties (account_id, label) VALUES (${outsideBuyer}, 'outside')`;
    await sql`INSERT INTO agent_costs (account_id, cost_usd) VALUES (${earningsAccount}, 0.003)`;
    const response = await get("/agent/earnings", { headers: { Cookie: ownerCookie } });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const { earnings } = await response.json();
    expect(earnings).toMatchObject({
      salesUsd: 0.15, outsideSalesUsd: 0.05, testSalesUsd: 0.071, supplierUsd: 0.03, otherIncomingUsd: 1,
      feesHbar: 0.01, feeCostUsd: 0.002, recordedCostsUsd: 0.003, partial: false,
      settledCalls: { sold: 3, testSold: 2, bought: 1 }, x402PnlUsd: 0.191, notes: [], maxTransactions: 300,
      rows: [{ kind: "sale", outside: false }, { kind: "sale", outside: false }, { kind: "sale", outside: true, hashscanUrl: expect.stringContaining("hashscan.io/testnet/transaction/") },
        { kind: "supplier" }, { kind: "testSale" }, { kind: "testSale" }, { kind: "otherIncoming" }],
    });
    expect(earnings.marginUsd).toBeCloseTo(0.186);
  });

  it("shows facilitator sales and spend publicly for an offline listing's payout wallet", async () => {
    const { ownerCookie } = await connect("Local publisher test", "https://client.example/local-publisher", "none");
    const [profile] = await sql`UPDATE profiles SET wallet_state = 'ready', hedera_account = ${earningsAccount}
      WHERE id = (SELECT profile_id FROM wallet_identities WHERE account = ${"hedera:testnet:" + account})
      RETURNING id, public_agent_id`;
    const [merchant] = await sql`INSERT INTO merchants (name, base_url, challenge, token_hash)
      VALUES ('Local Research', 'https://research.example', 'test', ${randomBytes(15).toString("hex")}) RETURNING id`;
    const listings = [];
    for (const [index, payTo] of [payout, payout, secondPayout].entries()) {
      const [listing] = await sql`INSERT INTO listings (merchant_id, method, url, price_atomic, pay_to, status)
        VALUES (${merchant.id}, 'POST', ${`${base}/share/publisher-${account}-${index}`}, 50000, ${payTo}, 'active') RETURNING id`;
      listings.push(listing);
      await sql`INSERT INTO local_shares (id, profile_id, listing_id, config, paused, expires_at)
        VALUES (gen_random_uuid(), ${profile.id}, ${listing.id}, '{}'::jsonb, false, now() + interval '1 hour')`;
    }
    const publicPath = `/local-agents/${profile.public_agent_id}`;
    const profileResponse = await get(publicPath);
    expect(await profileResponse.json()).toMatchObject({ name: "Local Research", listings: listings.map(listing => ({
      serviceId: String(listing.id), local: { status: "offline", agentId: profile.public_agent_id },
    })) });

    const publicEarnings = await get(publicPath + "/earnings");
    expect(publicEarnings.status).toBe(200);
    expect(publicEarnings.headers.get("cache-control")).toBe("no-store");
    const result = await publicEarnings.json();
    expect(result).toMatchObject({ days: 7, unavailableAccounts: [], wallets: [
      { account: payout, salesUsd: 0.06, testSalesUsd: 0.01, supplierUsd: 0.03, x402PnlUsd: 0.03, sold: 2, bought: 1,
        rows: [{ kind: "sale", amountUsd: 0.05, hashscanUrl: expect.stringContaining("hashscan.io/testnet/transaction/") },
          { kind: "sale", amountUsd: 0.01, test: true }, { kind: "supplier", amountUsd: 0.03 }] },
      { account: secondPayout, sold: 0, bought: 0, x402PnlUsd: 0, rows: [] },
    ] });
    expect(result.wallets[0].series).toHaveLength(7);
    expect(result.wallets[0].series.at(-1).pnlUsd).toBe(0.03);
    expect(result.wallets[0]).not.toHaveProperty("otherIncomingUsd");
    expect(logQueries).toHaveLength(5);
    expect(logQueries.every(query => !query.includes(earningsAccount))).toBe(true);
    expect((await post("/agent/earnings/publication", { enabled: false }, ownerCookie)).status).toBe(404);
  });

  it("requires owner approval for a deposit and keeps its source, destination and transaction fixed", async () => {
    const connected = await connect("Funding test", "https://client.example/funding", "none");
    const client = await mcp(connected.access_token);
    const [profile] = await sql`SELECT profile_id FROM wallet_identities WHERE account = ${"hedera:testnet:" + account}`;
    await sql`UPDATE profiles SET wallet_state = 'ready', hedera_account = '0.0.8001' WHERE id = ${profile.profile_id}`;
    const { seal } = await import("../apps/market/src/signer.ts");
    const { enc, iv, tag } = seal(Buffer.from(PrivateKey.generateECDSA().toBytesRaw()));
    await sql`INSERT INTO wallet_keys (profile_id, enc_key, iv, tag) VALUES (${profile.profile_id}, ${enc}, ${iv}, ${tag})`;
    const { mirrorTxId } = await import("../packages/shared/src/mirror.ts");
    const owner = connected.ownerCookie;

    const draft = await toolJson(client, "request_wallet_funding", { token: "USDC", amount: "1.005" });
    expect(draft).toMatchObject({ amount: "1.005", token: "0.0.429274", agentAccount: "0.0.8001", status: "awaiting_owner_approval" });
    expect(draft.approvalUrl).toBe(`${base}/agent?fund=${draft.requestId}#fund-wallet`);
    const path = `/agent/funding/${draft.requestId}`;
    expect((await get(path)).status).toBe(401);
    expect((await post(path + "/prepare", {}, owner, "https://other.example")).status).toBe(403);
    const [a, b] = await Promise.all([post(path + "/prepare", {}, owner), post(path + "/prepare", {}, owner)]);
    expect(a.status).toBe(200);
    const prepared = await a.json();
    expect(await b.json()).toEqual(prepared);
    expect(inspectHederaTransaction(prepared.transactionList)).toMatchObject({
      transactionIdAccountId: account, hbarTransfers: [], tokenTransfers: {
        "0.0.429274": [{ accountId: "0.0.8001", amount: "1005000" }, { accountId: account, amount: "-1005000" }],
      },
    });
    const status = { request_id: draft.requestId };
    expect(await toolJson(client, "wallet_funding_status", status)).toMatchObject({ status: "awaiting_wallet_or_network" });
    confirmedTransactions.add(mirrorTxId(prepared.transactionId));
    expect(await toolJson(client, "wallet_funding_status", status)).toMatchObject({ status: "confirmed" });
    expect((await post(path + "/prepare", {}, owner)).status).toBe(409);
    expect((await post("/agent/funding", { token: "HBAR", amount: "0.000000001" }, owner)).status).toBe(400);

    const custom = await (await post("/agent/funding", { token: "0.0.7777", amount: "0.123" }, owner)).json();
    const customPath = `/agent/funding/${custom.requestId}/prepare`;
    const association = await (await post(customPath, {}, owner)).json();
    expect(association.kind).toBe("association");
    const tx = Transaction.fromBytes(Buffer.from(association.transactionList, "base64")) as TokenAssociateTransaction;
    expect(tx).toBeInstanceOf(TokenAssociateTransaction);
    expect(tx.accountId?.toString()).toBe("0.0.8001");
    expect(tx.tokenIds.map(id => id.toString())).toEqual(["0.0.7777"]);
    expect(tx.transactionId?.accountId?.toString()).toBe(account);
    confirmedTransactions.add(mirrorTxId(association.transactionId));
    const transfer = await (await post(customPath, {}, owner)).json();
    expect(transfer.kind).toBe("transfer");
    expect(inspectHederaTransaction(transfer.transactionList).tokenTransfers["0.0.7777"]).toEqual([
      { accountId: "0.0.8001", amount: "123" }, { accountId: account, amount: "-123" },
    ]);
    await client.close();
  });
});
