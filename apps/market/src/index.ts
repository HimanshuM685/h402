import { readFileSync } from "node:fs";
import { mountLocalRelay } from "./local-relay.ts";
import { mountLocalAgents } from "./local-agents.ts";
import express from "express";
import { applySchema, sql } from "../../../packages/shared/src/db.ts";
import { mountAgentPages } from "./agent.ts";
import { addListing, createMerchant, disableListing, merchantByToken, searchListings, verifyMerchant } from "./catalog.ts";
import { kickHcs, startHcsWorker } from "./hcs.ts";
import { mountIdentityResolver } from "./identity.ts";
import { purgeExpired } from "./oauth.ts";
import { refreshBazaar } from "./discovery.ts";
import { bearer, mountMcp } from "./mcp.ts";
import { mountOAuth } from "./oauth.ts";
import { PolicyError } from "./policy.ts";
import { perIp } from "./limit.ts";
import { assertPublicHttps, merchantText } from "./net.ts";
import { callByService, callUrl, kickReconciler, profileByToken, walletStatus } from "./signer.ts";
import { apiHeaders, publicCors } from "../../../packages/shared/src/headers.ts";
import { looksLikeEnsName, resolveAgentCached } from "../../../packages/shared/src/ens.ts";
import { normalize } from "viem/ens";
import { backfillNames, claimLabel, enableSpawns, merchantEns, registrationFile, saveConsent } from "./ens-agents.ts";

const app = express();
app.disable("x-powered-by");
app.use(apiHeaders);
app.use(["/listings", "/audit", "/health", "/agents"], publicCors);
app.set("trust proxy", 1); // behind Nginx: x402 resource URLs must say https
app.use(express.json({ limit: "100kb" }));
app.use((req, _res, next) => { req.body ??= {}; next(); }); // missing body: handlers see {} and answer 400, not a TypeError 500
app.use((_req, _res, next) => { refreshBazaar(); next(); }); // traffic-driven Bazaar import: at most once per TTL, in the background

// Neon bills compute while the database is awake and suspends it after 5 idle minutes, so nothing here polls.
// Housekeeping rides on requests that query the database anyway; bots on other paths never wake it.
const lastRun = new Map<string, number>();
const every = (name: string, ms: number, fn: () => unknown) => {
  if (Date.now() - (lastRun.get(name) ?? 0) < ms) return;
  lastRun.set(name, Date.now());
  Promise.resolve().then(fn).catch(e => console.error(`${name}:`, (e as Error).message));
};
app.use(["/listings", "/mcp", "/api", "/agent", "/merchant", "/authorize", "/token", "/register"], (_req, _res, next) => {
  every("hcs", 60_000, () => kickHcs());                // events enqueued by other processes (bootstrap verify, ledger --publish)
  every("reconcile", 30_000, () => kickReconciler(0));
  every("oauth purge", 3_600_000, purgeExpired);
  next();
});

type Handler = (req: express.Request, res: express.Response) => Promise<unknown>;
// Errors that carry a 4xx (or 502: upstream merchant) status are meant for the caller; anything else is logged and answered with a generic 500.
const wrap = (fn: Handler) => (req: express.Request, res: express.Response) =>
  fn(req, res)
    .then(r => { if (!res.headersSent) res.json(r); })
    .catch(e => {
      const status = (e as { status?: unknown } | null)?.status;
      if (typeof status === "number" && (status >= 400 && status < 500 || status === 502 || status === 503)) return void res.status(status).json({ error: (e as Error).message });
      console.error(`${req.method} ${req.path} failed:`, e instanceof Error ? e.stack : e);
      res.status(500).json({ error: "h402 could not complete the request. Try again." });
    });

const merchantAuth = async (req: express.Request) => {
  const m = await merchantByToken(req.get("authorization")?.replace(/^Bearer /, ""));
  if (!m) throw Object.assign(new Error("merchant token required"), { status: 401 });
  return m;
};

// Merchant API. Registration and verify make the market fetch a URL the caller chose: public https only, and rate-limited.
const merchantLimit = perIp(5, 3_600_000, "Too many merchant registrations or verifications from this address. Try again in an hour.");
app.post("/merchants", merchantLimit, wrap(async req => {
  const url = await assertPublicHttps(String(req.body?.baseUrl ?? ""));
  const name = merchantText(req.body?.name, 80);
  if (!name) throw Object.assign(new Error("name required"), { status: 422 });
  return createMerchant(name, url.origin);
}));
app.post("/merchant/listings", wrap(async req => addListing(await merchantAuth(req), String(req.body.method ?? "POST"), String(req.body.path))));
app.post("/merchant/verify", merchantLimit, wrap(async req => {
  const merchant = await merchantAuth(req);
  await assertPublicHttps(merchant.base_url);
  return verifyMerchant(merchant);
}));
// The merchant's ENS name, and the ENSIP-28 consent its payee key signs to make the name Verified.
// Each read resolves the name on chain, so it has its own limit; consent has its own bucket, apart from register/verify.
app.get("/merchant/ens", perIp(30, 60_000), wrap(async req => merchantEns((await merchantAuth(req)).id)));
app.post("/merchant/ens", merchantLimit, wrap(async req => claimLabel((await merchantAuth(req)).id, String(req.body?.label ?? ""))));
app.post("/merchant/ens/consent", perIp(10, 3_600_000, "Too many consent attempts from this address. Try again in an hour."), wrap(async req => {
  const merchant = await merchantAuth(req);
  const { signature, expiresAt } = req.body ?? {};
  if (!/^0x[0-9a-f]{130}$/i.test(String(signature)) || !/^\d{1,12}$/.test(String(expiresAt))) {
    throw Object.assign(new Error("send { signature: 0x… (65 bytes), expiresAt } from GET /merchant/ens"), { status: 400 });
  }
  return saveConsent(merchant.id, signature, String(expiresAt));
}));
app.post("/merchant/listings/:id/disable", wrap(async req => disableListing(await merchantAuth(req), Number(req.params.id))));

// Agent API (same bearer as MCP; for agents that do not speak MCP, e.g. the report agent)
const agentAuth = async (req: express.Request) => {
  const p = await profileByToken(bearer(req));
  if (!p) throw Object.assign(new Error("bearer token required"), { status: 401 });
  return p;
};
const agent = (fn: Handler) => wrap((req, res) => fn(req, res).catch(e => {
  throw e instanceof PolicyError ? Object.assign(new Error(`${e.code}: ${e.message}`), { status: e.code === "over_budget" ? 402 : 409 }) : e;
}));
app.post("/api/call_service", agent(async req => {
  const profile = await agentAuth(req);
  // service may be a serviceId or a verified ENS name (+ path); service_id is the older field.
  return callByService(profile, String(req.body.service ?? req.body.service_id ?? ""), req.body.path ? String(req.body.path) : undefined,
    req.body.input ?? {}, Number(req.body.max_price), req.body.idempotency_key);
}));
app.post("/api/call_url", agent(async req => callUrl(
  await agentAuth(req), String(req.body.url ?? ""), String(req.body.method ?? "POST"),
  req.body.input ?? {}, Number(req.body.max_price), req.body.idempotency_key,
)));
app.get("/api/wallet_status", agent(async req => walletStatus(await agentAuth(req))));
// Package-agent per-job books (same DB as report-agent). Public read for the marketplace UI.
app.get("/books", publicCors, wrap(async req => {
  const limit = typeof req.query.limit === "string" ? Number(req.query.limit) : 20;
  const rows = await sql`SELECT books, created_at FROM report_jobs
    WHERE books IS NOT NULL ORDER BY created_at DESC LIMIT ${Math.min(50, Math.max(1, Number.isFinite(limit) ? limit : 20))}`;
  return rows.map(r => ({ ...(r.books as object), createdAt: new Date(r.created_at).toISOString() }));
}));
app.get("/books/:jobId", publicCors, wrap(async req => {
  const [row] = await sql`SELECT books, created_at FROM report_jobs WHERE job_id = ${String(req.params.jobId)} AND books IS NOT NULL`;
  if (!row) throw Object.assign(new Error("job not found"), { status: 404 });
  return { ...(row.books as object), createdAt: new Date(row.created_at).toISOString() };
}));
// Each sign-in page view stores a login row, and each new wallet costs the operator HBAR: limit both per IP.
app.get(["/agent", "/authorize"], perIp(60, 600_000));
app.post("/agent/wallet", perIp(5, 3_600_000, "Too many wallet requests from this address. Try again in an hour."));
mountAgentPages(app);
mountLocalRelay(app);
mountOAuth(app);
mountMcp(app);

// Liveness for monitors: no database by default, so polling it does not keep Neon awake. ?db=1 also pings Postgres.
const version = JSON.parse(readFileSync(new URL("../../../package.json", import.meta.url), "utf8")).version ?? null;
app.get("/health", async (req, res) => {
  const body = { ok: true, version, commit: process.env.GIT_COMMIT || null };
  if (req.query.db !== "1") return void res.json(body);
  try { await sql`SELECT 1`; res.json({ ...body, db: "ok" }); }
  catch { res.status(503).json({ ...body, ok: false, db: "unreachable" }); }
});

// Public catalog
mountIdentityResolver(app);
mountLocalAgents(app);
// Public audit trail: the HCS topic every listing change and settlement is posted to.
// Cached so judges and monitors polling it do not keep Neon awake.
let audit: { at: number; value: unknown } | undefined;
app.get("/audit", wrap(async () => {
  if (audit && Date.now() - audit.at < 60_000) return audit.value;
  const topicId = process.env.HCS_TOPIC_ID || null;
  const [row] = await sql`SELECT max(seq) AS seq, max(published_at) AS at FROM outbox WHERE published_at IS NOT NULL`;
  const value = {
    topicId,
    hashscanTopicUrl: topicId ? `https://hashscan.io/testnet/topic/${topicId}` : null,
    lastSequence: row?.seq == null ? null : Number(row.seq),
    lastVerifiedAt: row?.at ? new Date(row.at).toISOString() : null,
  };
  audit = { at: Date.now(), value };
  return value;
}));

app.get("/listings", (_req, res, next) => {
  if (process.env.HCS_TOPIC_ID) res.set("X-HCS-Topic", process.env.HCS_TOPIC_ID);
  next();
}, wrap(async req => {
  const { q, max_price: maxPrice, after, method, limit, verified } = req.query;
  const price = maxPrice === undefined ? undefined : Number(maxPrice);
  if (price !== undefined && !(Number.isFinite(price) && price > 0)) throw Object.assign(new Error("max_price must be a positive number of USD"), { status: 422 });
  const cursor = typeof after === "string" && /^[1-9]\d{0,18}$/.test(after) && BigInt(after) <= 9223372036854775807n
    ? after : undefined;
  const pageSize = typeof limit === "string" ? Number(limit) : NaN;
  return searchListings(typeof q === "string" ? q.trim().slice(0, 200) : undefined, price, {
    after: cursor,
    method: typeof method === "string" ? method : undefined,
    limit: Number.isInteger(pageSize) ? Math.min(50, Math.max(1, pageSize)) : 50,
    verifiedOnly: verified === "1" || verified === "true",
  });
}));

// ENS agent names (Sepolia, ENSv2). Read live from chain; ens_names is only a hint (agentId) and a reverse index.
app.use("/ens", publicCors, perIp(120, 60_000));
const ensNameParam = (v: unknown) => {
  const name = typeof v === "string" ? v.trim().toLowerCase() : "";
  if (!looksLikeEnsName(name) || name.length > 255) throw Object.assign(new Error("name must be an ENS name such as agent.example.eth"), { status: 400 });
  try { return normalize(name); } catch { throw Object.assign(new Error("name is not a valid ENS name"), { status: 400 }); }
};
const agentIdHint = async (name: string) => (await sql`SELECT agent_id FROM ens_names WHERE name = ${name}`)[0]?.agent_id ?? null;
app.get("/ens/agent", wrap(async req => {
  const name = ensNameParam(req.query.name);
  return resolveAgentCached(name, { agentId: await agentIdHint(name) });
}));
// Small forward (?name=) and reverse (?account=0.0.x) lookups. Reverse answers only when the name resolves back to it.
app.get("/ens", wrap(async req => {
  if (typeof req.query.account === "string") {
    const account = req.query.account;
    if (!/^0\.0\.\d{1,12}$/.test(account)) throw Object.assign(new Error("account must be 0.0.x"), { status: 400 });
    const [row] = await sql`SELECT name FROM ens_names WHERE pay_to = ${account} AND status <> 'retired'`;
    const a = row ? await resolveAgentCached(row.name).catch(() => undefined) : undefined;
    return { account, name: a?.accountId === account ? a.name : null };
  }
  const a = await resolveAgentCached(ensNameParam(req.query.name));
  // verified: null means "could not check right now" (RPC trouble), never shown as Unverified.
  return { name: a.name, alias: a.alias, account: a.accountId, verified: a.verified || !a.incomplete ? a.verified : null };
}));
// ERC-8004 registration file (the agentURI). /agents/:account belongs to the HCS-14 identity resolver (identity.ts).
app.get("/ens/agents/:file", wrap(async (req, res) => {
  const label = String(req.params.file).match(/^([a-z0-9-]{1,32})\.json$/)?.[1];
  const file = label ? await registrationFile(label) : undefined;
  if (!file) throw Object.assign(new Error("no such agent"), { status: 404 });
  res.set("Cache-Control", "public, max-age=60");
  return file;
}));

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
app.get("/", wrap(async (_req, res) => {
  const rows = await searchListings();
  const trs = rows.map(r => `<tr><td>${esc(r.serviceId)}</td><td><code>${esc(r.method)} ${esc(r.url)}</code></td><td>$${esc(r.priceUsd)}${r.verified ? "" : " <small>(Bazaar, unverified)</small>"}</td>
<td><a href="https://hashscan.io/testnet/account/${esc(r.payTo)}">${esc(r.payTo)}</a></td><td>${esc(r.description)}</td></tr>`).join("");
  res.type("html").send(`<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">
<title>h402 catalog</title>
<style>body{font:15px system-ui;margin:2rem auto;max-width:960px;padding:0 16px}td,th{padding:6px 10px;border-bottom:1px solid #ddd;text-align:left;vertical-align:top}code{font-size:13px}</style>
<h1>h402: paid routes on Hedera x402</h1>
<p>Active listings. Verified ones were activated after a settled h402 test payment; Bazaar imports were not. JSON: <a href="/listings">/listings</a></p>
<table><tr><th>ID</th><th>Route</th><th>Price</th><th>Pay to</th><th>Description</th></tr>${trs}</table>`);
}));

const port = Number(process.env.MARKET_PORT ?? 4000);
app.use((error: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (res.headersSent) { next(error); return; }
  const status = (error as { status?: unknown } | null)?.status;
  if (typeof status === "number" && status >= 400 && status < 500) { // body-parser: bad JSON, too large, bad encoding
    res.status(status).json({ error: error instanceof SyntaxError ? "Invalid JSON." : (error as Error).message });
    return;
  }
  if (error instanceof PolicyError) {
    res.status(error.code === "rate_limited" ? 429 : 409).json({ error: error.message });
    return;
  }
  console.error("Market request failed", error instanceof Error ? error.stack : error);
  res.status(500).json({ error: "h402 could not complete the request. Try again." });
});
// Use the same database connection as the routes, and serve requests only after the schema is ready.
await applySchema();
app.listen(port, () => {
  console.log(`market on :${port}`);
  enableSpawns();
  backfillNames().catch(e => console.warn("ens backfill:", (e as Error).message));
});
startHcsWorker();
refreshBazaar(); // first Bazaar import at boot; afterwards traffic triggers it (see the middleware above)
kickReconciler(0); // finish purchases an earlier run left; re-arms only while some are unfinished
