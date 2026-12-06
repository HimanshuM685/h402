// ENS agent names: what h402 publishes for a Hedera account (records, ERC-8004 registration file) and the ens_names cache.
import { sql } from "../../../packages/shared/src/db.ts";
import { NETWORK, PUBLIC_URL, SITE_URL, USDC } from "../../../packages/shared/src/pins.ts";
import { encodeAbiParameters, type Hex } from "viem";
import { normalize } from "viem/ens";
import { HEDERA_COIN_TYPE, HEDERA_EVM_CHAIN, PRICE_KEY, STATUS_KEY, type AgentView, ensChain, erc8004Registry, liveReaders, looksLikeEnsName, resolveAgentCached } from "../../../packages/shared/src/ens.ts";
import { ENS_AGENTS, type RecordWrite, ensureName, ensureResolver, isRegistered, walletFrom, writeRecords } from "../../../packages/shared/src/ens-tx.ts";
import { accountsKey, consentTypedData, encodeAccounts, proofKey, verifyConsent } from "../../../packages/shared/src/ensip28.ts";
import { nameRefusal, pickRoute } from "../../../packages/shared/src/buy-by-name.ts";
import { PolicyError } from "./policy.ts";
import { encodeEntry, hederaLongZero } from "../../../packages/shared/src/erc7930.ts";
import { mirror } from "../../../packages/shared/src/mirror.ts";

export const parentName = () => {
  const p = process.env.ENS_PARENT_NAME?.trim().toLowerCase();
  if (!p) throw new Error("ENS_PARENT_NAME is not set");
  return p;
};

/** ENSIP-31 payment-preference: USDC on Hedera testnet, written as eip155:296 (no CAIP-350 profile for hedera yet). */
export const paymentPreference = () => encodeEntry(296, hederaLongZero(USDC));

/** The EVM alias the mirror shows for 0.0.x, or null (then the name cannot be tied to that account). */
export async function aliasOf(accountId: string) {
  const a = await mirror<{ evm_address: string | null }>(`/api/v1/accounts/${accountId}`);
  const evm = a?.evm_address?.toLowerCase();
  return evm && !/^0x0{24}/.test(evm) ? evm : null; // long-zero form means no alias
}

/**
 * Active h402-verified listings paid to `accountId` from the merchant that owns its name: the one recorded on the name,
 * else the first merchant to list that payee. pay_to is only what a merchant's own quote claims, so another merchant
 * quoting the same account must not add routes to the name.
 * ponytail: before a name exists, the first lister wins; it still cannot get Verified without the payee key's consent.
 */
// Names are for always-on merchant endpoints only. A local share (an API on someone's laptop, temporary and often
// offline) is not a merchant: it never gets a name, and a name never lists or pays one. The merchant_listings view
// (db/schema.sql) holds that rule; every query that picks listings for a name reads from it.
export const listingsOf = (accountId: string) => sql`SELECT l.id::text AS id, l.method, l.url, l.description, l.display_name, l.input_schema,
  l.price_atomic, m.name AS merchant FROM merchant_listings l JOIN merchants m ON m.id = l.merchant_id
  WHERE l.pay_to = ${accountId} AND l.status = 'active'
    AND l.merchant_id = coalesce((SELECT merchant_id FROM ens_names WHERE pay_to = ${accountId}),
      (SELECT merchant_id FROM merchant_listings WHERE pay_to = ${accountId} AND status = 'active' ORDER BY id LIMIT 1))
  ORDER BY l.id`;

/** The merchant's first active always-on listing, if any. */
const firstListing = async (merchantId: string | number) =>
  (await sql`SELECT pay_to FROM merchant_listings WHERE merchant_id = ${merchantId} AND status = 'active' ORDER BY id LIMIT 1`)[0];

/** ENSIP-26 agent-context: Markdown plus one JSON block. Price is left out (it lives in com.h402.price-usd). */
export async function agentContext(accountId: string) {
  const rows = await listingsOf(accountId);
  const name = rows[0]?.merchant ?? accountId;
  const sells = rows.map(r => r.display_name || r.description).filter(Boolean).join("; ") || "x402 APIs";
  const doc = {
    name, sells,
    routes: rows.map(r => ({ method: r.method, url: r.url, inputSchema: r.input_schema })),
    payment: { scheme: "exact", network: NETWORK, asset: USDC, x402: 2 },
  };
  return `# ${name}\n\nPay-per-call x402 APIs on Hedera testnet, listed and test-bought by h402. Call a route; it answers 402 with the price, `
    + `then pay in USDC (${USDC}) with an x402 v2 exact payment.\n\n\`\`\`json\n${JSON.stringify(doc, null, 2)}\n\`\`\`\n`;
}

/**
 * Highest active listing price for the account, as a decimal USD string (com.h402.price-usd). Buyers refuse a quote
 * above the advertised price, so it must cover the dearest route.
 */
export async function priceUsd(accountId: string) {
  const rows = await listingsOf(accountId);
  if (!rows.length) return null;
  const max = rows.reduce((a, r) => (BigInt(r.price_atomic) > a ? BigInt(r.price_atomic) : a), 0n);
  return (Number(max) / 1e6).toString();
}

/** The records h402 writes for an agent name (owner-written; status/price may later be changed by the delegated alias). */
export async function agentRecords(accountId: string, alias: string | null, opts: { price?: boolean } = {}) {
  const records: ({ type: "addr"; coinType: number; address: string } | { type: "text"; key: string; value: string } | { type: "data"; key: string; value: `0x${string}` })[] = [];
  if (alias) records.push({ type: "addr", coinType: 60, address: alias }, { type: "addr", coinType: HEDERA_COIN_TYPE, address: alias });
  records.push(
    { type: "text", key: "agent-context", value: await agentContext(accountId) },
    { type: "text", key: "agent-endpoint[mcp]", value: `${PUBLIC_URL}/mcp/public` },
    { type: "text", key: "agent-endpoint[web]", value: `${SITE_URL}/marketplace/merchants/testnet/${accountId}` },
    { type: "text", key: STATUS_KEY, value: "active" },
    { type: "data", key: "payment-preference", value: paymentPreference() },
  );
  const price = opts.price ? await priceUsd(accountId) : null;
  if (price) records.push({ type: "text", key: PRICE_KEY, value: price });
  return records;
}

/** Lowercase a-z0-9 and hyphens, at most 32 characters. */
export const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32).replace(/-+$/, "");

/** ERC-8004 registration file (https://eips.ethereum.org/EIPS/eip-8004#registration-v1) for one label. */
export async function registrationFile(label: string) {
  const [row] = await sql`SELECT * FROM ens_names WHERE label = ${label}`;
  if (!row) return undefined;
  const rows = await listingsOf(row.pay_to);
  return {
    type: "https://eips.ethereum.org/EIPS/eip-8004#registration-v1",
    name: row.name,
    description: `${rows[0]?.merchant ?? row.pay_to}: x402 APIs on Hedera testnet (${rows.map(r => `${r.method} ${new URL(r.url).pathname}`).join(", ") || "no active routes"}). Paid in USDC ${USDC}, settled by an x402 facilitator.`,
    image: `${SITE_URL}/icon.svg`,
    services: [
      { name: "web", endpoint: `${SITE_URL}/agents/${row.name}` },
      { name: "MCP", endpoint: `${PUBLIC_URL}/mcp/public`, version: "2025-06-18" },
      { name: "ENS", endpoint: row.name, version: "v1" },
    ],
    x402Support: true,
    active: row.status === "active",
    registrations: row.agent_id ? [{ agentId: Number(row.agent_id), agentRegistry: `eip155:${ensChain().id}:${erc8004Registry()}` }] : [],
    supportedTrust: [],
  };
}

type Route = { id: string; method: string; url: string };
export type ServiceDeps = {
  resolve(name: string): Promise<AgentView>;
  routes(accountId: string): Promise<Route[]>;
};
const liveDeps: ServiceDeps = {
  // No agentId: paying needs forward, mirror and consent, not the ERC-8004 link.
  resolve: name => resolveAgentCached(name, { fresh: true }),
  routes: accountId => listingsOf(accountId) as unknown as Promise<Route[]>,
};

/** ENSIP-15 normalized name, or a bad_input refusal. */
export function ensName(s: string) {
  try { return normalize(s.trim().toLowerCase()); } catch { throw new PolicyError("bad_input", `${s} is not a valid ENS name`); }
}

/**
 * A serviceId passes through. An ENS name is read live on chain and must be verified (name, Hedera account and the
 * account's ENSIP-28 consent agree) and active. The route comes from the name's on-chain agent-context and must be an
 * active h402 listing of the name's own merchant, paid to that account.
 */
export async function resolveService(service: string, path?: string, deps: ServiceDeps = liveDeps): Promise<{ serviceId: string; ensName?: string }> {
  const s = service.trim();
  if (!looksLikeEnsName(s)) return { serviceId: s };
  const agent = await deps.resolve(ensName(s));
  const refusal = nameRefusal(agent);
  if (refusal) throw new PolicyError(refusal.code, refusal.message);
  let route: { method: string; url: string };
  try { route = pickRoute(agent, path); } catch (e) { throw new PolicyError("not_found", (e as Error).message); }
  const hit = (await deps.routes(agent.accountId!)).find(r => r.url === route.url && r.method.toUpperCase() === route.method);
  if (!hit) throw new PolicyError("not_found", `${agent.name} lists ${route.method} ${route.url}, but that is not an active h402 listing of the name's merchant`);
  return { serviceId: hit.id, ensName: agent.name };
}

/**
 * Listing ids a name could have been paid through (DB only), for replaying a settled purchase while the chain is
 * unreachable. Wider than listingsOf on purpose (any status, local shares too): it only finds purchases that already
 * settled, so a route that was payable by name before must still find its receipt.
 */
export async function replayCandidates(service: string, path?: string): Promise<string[]> {
  const [row] = await sql`SELECT pay_to FROM ens_names WHERE name = ${ensName(service)}`;
  if (!row) return [];
  const routes = await sql`SELECT id::text AS id, url FROM listings WHERE pay_to = ${row.pay_to} AND source = 'h402'`;
  return routes.filter(r => !path || new URL(r.url).pathname === path).map(r => r.id as string);
}

// ---- Automatic merchant names ----------------------------------------------------------------------------------

/** Names can be written only when the operator key and parent are configured. */
export const canSpawn = () => !!process.env.ENS_OPERATOR_KEY && !!process.env.ENS_PARENT_NAME?.trim();
const dailyCap = () => {
  const n = Number.parseInt(process.env.ENS_SPAWN_DAILY_CAP ?? "", 10);
  return Number.isFinite(n) && n >= 0 ? n : 5;
};

// Every ENS_OPERATOR_KEY transaction goes through one queue, so two writers never take the same nonce.
let opChain: Promise<unknown> = Promise.resolve();
export function serial<T>(fn: () => Promise<T>): Promise<T> {
  const run = opChain.then(fn, fn);
  opChain = run.catch(() => undefined);
  return run;
}

// ---- Labels merchants choose --------------------------------------------------------------------------------

// h402's own agent labels come from ENS_AGENTS, so a new built-in agent is reserved before ens:setup creates it.
const RESERVED = [...ENS_AGENTS.keys(), "h402", "www", "api", "admin", "agent", "agents", "market", "test", "ens"];
const reserved = () => new Set([...RESERVED, ...(process.env.ENS_RESERVED_LABELS ?? "").split(",").map(s => s.trim().toLowerCase()).filter(Boolean)]);

/** Why `label` cannot be claimed, or null. Lowercase a-z, 0-9 and inner hyphens, 3-32 characters, not reserved. */
export function checkLabel(label: string): string | null {
  if (!/^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/.test(label)) return "use 3-32 lowercase letters, digits or hyphens, starting and ending with a letter or digit";
  if (reserved().has(label)) return `${label} is reserved`;
  return null;
}

/** Labels in `labels` already used by a name or claimed by another merchant (one query). */
const takenInDb = async (labels: string[], merchantId?: string | number) => new Set((await sql`
  SELECT label FROM ens_names WHERE label = ANY(${labels})
  UNION SELECT ens_label FROM merchants WHERE ens_label = ANY(${labels}) AND id IS DISTINCT FROM ${merchantId ?? null}`).map(r => r.label as string));

/** Free in h402 and on chain. isRegistered throws when the chain cannot be read, so an outage never reads as free. */
const labelFree = async (label: string, merchantId?: string | number) =>
  !(await takenInDb([label], merchantId)).has(label) && !(await isRegistered(`${label}.${parentName()}`));

/**
 * Reserve the label a merchant wants. Its name is created from it at verification (or now, if a listing is already
 * active). Names are fixed once created, so a claim after that is refused.
 */
export async function claimLabel(merchantId: string | number, raw: string) {
  if (!canSpawn()) throw Object.assign(new Error("ENS names are off on this server."), { status: 503 });
  const label = raw.trim();
  const bad = checkLabel(label);
  if (bad) throw Object.assign(new Error(bad), { status: 400 });
  const named = await nameOf(merchantId);
  if (named) throw Object.assign(new Error(`your name is ${named.name}; names are fixed once created`), { status: 409 });
  if (!(await labelFree(label, merchantId))) throw Object.assign(new Error(`${label}.${parentName()} is taken`), { status: 409 });
  try { await sql`UPDATE merchants SET ens_label = ${label} WHERE id = ${merchantId}`; }
  catch (e) {
    if ((e as { code?: string }).code === "23505") throw Object.assign(new Error(`${label}.${parentName()} is taken`), { status: 409 });
    throw e;
  }
  const l = await firstListing(merchantId);
  if (l) queueSpawn(l.pay_to);
  return { claimedLabel: label, name: `${label}.${parentName()}`,
    message: l ? "Your name is being created. Check GET /merchant/ens in a minute." : "Reserved. Your name is created when your first listing is verified." };
}

// Leading host labels that say what or where, not who: api.testnet.kashf.dev is kashf, eu.gateway.acme.com is acme.
const hostPrefixes = new Set(["www", "api", "apis", "app", "mcp", "x402", "pay", "payments", "gateway", "gw", "edge", "proxy", "rpc", "node",
  "services", "svc", "agent", "agents", "testnet", "mainnet", "test", "staging", "stage", "dev", "sandbox", "beta", "prod", "live"]);
// Versions (v1, v2-beta) and regions (eu, us-east, us-east-1, ap-south, eu2).
const hostNoise = (label: string) => hostPrefixes.has(label) || /^v\d+(-[a-z0-9]+)?$/.test(label)
  || /^(us|eu|ap|sa|ca|me|af|uk|asia|na|in|cn|jp|au)(-?(east|west|north|south|central|northeast|southeast))?(-?\d+)?$/.test(label);
const hostLabels = (url: string) => {
  let host: string;
  try { host = new URL(url).hostname.toLowerCase(); } catch { return []; }
  if (host === "localhost" || /^[\d.]+$/.test(host) || host.includes(":")) return []; // IPv4/IPv6/localhost: no brand to name
  const parts = host.split(".");
  while (parts.length > 2 && hostNoise(parts[0])) parts.shift();
  return parts;
};
const usable = (label: string) => label && !checkLabel(label) ? label : null;

/** The merchant's brand from its endpoint host: tinyx402.007575.xyz -> tinyx402, api.tendrilhq.com -> tendrilhq. Null if unusable. */
export const domainLabel = (url: string) => usable(slug(hostLabels(url)[0] ?? ""));

/** Closest names first: the domain, the domain plus the next host label, the service name. */
export function labelCandidates(url: string, serviceName: string) {
  const parts = hostLabels(url);
  return [...new Set([domainLabel(url), parts.length > 2 ? usable(slug(`${parts[0]}-${parts[1]}`)) : null, usable(slug(serviceName))]
    .filter((l): l is string => !!l))];
}

/**
 * The first candidate free in ens_names, unclaimed by another merchant and unregistered on chain, else
 * `<first>-<listingId>`. Never write to someone else's name. Runs inside `serial`, so two spawns cannot pick the same one.
 */
async function freeLabel(candidates: string[], listingId: string, merchantId: string | number) {
  const base = candidates[0] ?? "listing";
  const all = [...candidates, `${base.slice(0, 31 - listingId.length).replace(/-+$/, "")}-${listingId}`];
  const taken = await takenInDb(all, merchantId);
  for (const label of all) if (!taken.has(label) && !(await isRegistered(`${label}.${parentName()}`))) return label;
  throw new Error(`labels ${all.join(", ")} are all taken`);
}

/**
 * Give the Hedera account `payTo` (an active h402 listing's payee) the name <slug>.<parent>, or refresh its records.
 * The name resolves at once; it reads Verified only after the account signs ENSIP-28 consent (saveConsent).
 */
export async function spawnName(payTo: string) {
  const [l] = await sql`SELECT l.id::text AS id, l.merchant_id, l.url, l.display_name, m.name AS merchant, m.ens_label FROM merchant_listings l JOIN merchants m ON m.id = l.merchant_id
    WHERE l.pay_to = ${payTo} AND l.status = 'active' ORDER BY l.id LIMIT 1`;
  if (!l) throw new Error(`${payTo} has no active always-on listing (local endpoints do not get ENS names)`);
  const alias = await aliasOf(payTo);
  return serial(async () => {
    const op = walletFrom("ENS_OPERATOR_KEY");
    // Read, count, pick and reserve inside the queue: concurrent spawns see each other's rows, so the cap holds and
    // two payees never pick the same label.
    let [known] = await sql`SELECT * FROM ens_names WHERE pay_to = ${payTo}`;
    const fresh = !known || !(await isRegistered(known.name)); // reserved earlier, chain work not finished
    if (!known) {
      // Cheap checks first: no gas or cap slot for a payee that could never be verified.
      if (!alias) throw new Error("the payee has no EVM alias, so its name could never be Verified; use an ECDSA Hedera account as payTo");
      const cap = dailyCap();
      const [{ n }] = await sql`SELECT count(*)::int AS n FROM ens_names WHERE created_at > now() - interval '1 day'`;
      if (n >= cap) throw new Error(`the daily limit of ${cap} new names is reached; it is retried when you check GET /merchant/ens`);
      // The label the merchant claimed, if it is still free; otherwise the closest free one to its domain.
      const label = l.ens_label && await labelFree(l.ens_label, l.merchant_id) ? l.ens_label
        : await freeLabel(labelCandidates(l.url, l.display_name || l.merchant), l.id, l.merchant_id);
      const resolver = await ensureResolver(op);
      // Reserve the label before any name tx: the UNIQUE label also stops another process (pnpm ens:spawn) taking it.
      [known] = await sql`INSERT INTO ens_names (pay_to, label, name, resolver, status, merchant_id)
        VALUES (${payTo}, ${label}, ${`${label}.${parentName()}`}, ${resolver}, 'active', ${l.merchant_id}) RETURNING *`;
    }
    const { name, resolver } = known;
    await ensureName(op, name, resolver);
    // Status belongs to the merchant after the first write: never overwrite it on a refresh.
    const writes = (await agentRecords(payTo, alias)).filter(w => fresh || !(w.type === "text" && w.key === STATUS_KEY));
    await writeRecords(op, name, resolver, writes);
    await sql`UPDATE ens_names SET merchant_id = coalesce(merchant_id, ${l.merchant_id}) WHERE pay_to = ${payTo}`;
    console.log(`ens: ${name} -> ${payTo}`);
    return name;
  });
}

// Only the market process spawns (enableSpawns at boot): scripts that activate listings (bootstrap verify) exit right
// after, and would race the market for the same payees.
// ponytail: in-process queue, no DB polling. A crash mid-spawn is retried by the next boot backfill, the merchant's
// next GET /merchant/ens, or `pnpm ens:spawn`; move to the outbox if names must survive restarts exactly once.
let spawnsEnabled = false;
export const enableSpawns = () => { spawnsEnabled = true; };
const pending = new Set<string>(), again = new Set<string>();
const spawnErrors = new Map<string, string>();
/** Name the payee, or refresh its records (agent-context lists every route) after another listing is verified. */
export function queueSpawn(payTo: string) {
  if (!spawnsEnabled || !canSpawn()) return;
  if (pending.has(payTo)) { again.add(payTo); return; } // the running spawn may have read the listings too early: run once more
  pending.add(payTo);
  spawnName(payTo).then(() => spawnErrors.delete(payTo), e => {
    spawnErrors.set(payTo, (e as Error).message);
    console.warn(`ens spawn ${payTo}:`, (e as Error).message);
  }).finally(() => {
    pending.delete(payTo);
    if (again.delete(payTo)) queueSpawn(payTo);
  });
}

/** Boot backfill (one query, not a poll): name every active h402 payee that has none yet. */
export async function backfillNames() {
  if (!canSpawn()) return;
  const rows = await sql`SELECT DISTINCT l.pay_to FROM merchant_listings l LEFT JOIN ens_names e ON e.pay_to = l.pay_to
    WHERE l.status = 'active' AND e.pay_to IS NULL`;
  for (const r of rows) queueSpawn(r.pay_to);
}

// ---- Merchant consent (ENSIP-28): the payee's own key signs that the name may list it ------------------------

export const CONSENT_DAYS = 90;

/** The merchant's own name row (bound by merchant_id, not by a shared payTo). */
async function nameOf(merchantId: string | number) {
  const [row] = await sql`SELECT name, status, pay_to, resolver FROM ens_names WHERE merchant_id = ${merchantId} AND status <> 'retired' LIMIT 1`;
  return row;
}

/** The merchant's name and what to sign. bigint fields are decimal strings so the payload survives JSON. */
export async function merchantEns(merchantId: string | number) {
  const row = await nameOf(merchantId);
  if (!row) {
    if (!canSpawn()) return { name: null, message: "Automatic ENS names are off on this server." };
    const [m] = await sql`SELECT ens_label FROM merchants WHERE id = ${merchantId}`;
    const claimedLabel = m?.ens_label ?? null;
    const l = await firstListing(merchantId);
    if (!l) return { name: null, claimedLabel, nextStep: claimedLabel ? "verify your listing; the name is created then" : "claim a label (POST /merchant/ens) or verify your listing to get an automatic name",
      message: claimedLabel ? `Reserved ${claimedLabel}.${parentName()}: it is created after your first listing is verified.` : "No name yet: one is created after your first listing is verified." };
    queueSpawn(l.pay_to); // retry a spawn that hit the daily cap or failed
    const why = spawnErrors.get(l.pay_to);
    return { name: null, claimedLabel, nextStep: "wait for the name to be created",
      message: why ? `No name yet: ${why}.` : "Your name is being created. Check again in a minute." };
  }
  const alias = await aliasOf(row.pay_to);
  if (!alias) return { name: row.name, accountId: row.pay_to, verified: false, nextStep: "none: the payee cannot sign", message: "Your payee needs an ECDSA Hedera account with an EVM alias to sign consent." };
  const agent = await resolveAgentCached(row.name);
  const expiresAt = BigInt(Math.floor(Date.now() / 1000) + CONSENT_DAYS * 86400);
  const typed = consentTypedData(row.name, HEDERA_EVM_CHAIN, alias, expiresAt, ensChain().id);
  return {
    name: row.name, accountId: row.pay_to, alias, status: row.status, verified: agent.verified,
    nextStep: agent.verified ? "verified: agents can pay this name" : "sign consent: pnpm merchant ens consent <token>",
    // Expiry of the published proof (unix seconds), so the merchant can renew with pnpm ens:consent before it lapses.
    consentExpiresAt: agent.accounts.find(a => a.address === alias && a.consent === "valid")?.expiresAt ?? null,
    expiresAt: expiresAt.toString(), recordsChainId: ensChain().id,
    typedData: JSON.parse(JSON.stringify(typed, (_k, v) => typeof v === "bigint" ? v.toString() : v)),
  };
}

/** Check a consent signature locally, then have the operator publish it on the name. */
export async function saveConsent(merchantId: string | number, signature: Hex, expiresAt: string) {
  if (!canSpawn()) throw Object.assign(new Error("Automatic ENS names are off on this server."), { status: 503 });
  const row = await nameOf(merchantId);
  if (!row) throw Object.assign(new Error("No ENS name to sign for yet: check GET /merchant/ens."), { status: 409 });
  const alias = await aliasOf(row.pay_to);
  if (!alias) throw Object.assign(new Error("Your payee needs an ECDSA Hedera account with an EVM alias to sign consent."), { status: 409 });
  const proof = encodeAbiParameters([{ type: "uint256" }, { type: "bytes" }], [BigInt(expiresAt), signature]);
  const check = await verifyConsent({ name: row.name, accountChainId: HEDERA_EVM_CHAIN, account: alias, proof, recordsChainId: ensChain().id, hasCode: liveReaders.hasCode });
  if (check.consent !== "valid") throw Object.assign(new Error(`Consent is ${check.consent}: sign the typedData from GET /merchant/ens with the payee account's key.`), { status: 400 });
  // Never replace a published proof with one that expires sooner (an older, still-valid signature replayed).
  const published = (await resolveAgentCached(row.name, { fresh: true })).accounts.find(a => a.address === alias && a.consent === "valid")?.expiresAt;
  if (published && (check.expiresAt ?? 0) <= published) throw Object.assign(new Error("A consent that lasts as long or longer is already published."), { status: 409 });
  const writes: RecordWrite[] = [
    { type: "data", key: accountsKey(HEDERA_EVM_CHAIN), value: encodeAccounts([alias]) },
    { type: "data", key: "accounts-chains", value: `0x${BigInt(HEDERA_EVM_CHAIN).toString(16).padStart(64, "0")}` },
    { type: "data", key: proofKey(HEDERA_EVM_CHAIN, alias), value: proof },
  ];
  await serial(() => writeRecords(walletFrom("ENS_OPERATOR_KEY"), row.name, row.resolver, writes));
  return { name: row.name, consent: "valid", expiresAt: check.expiresAt };
}
