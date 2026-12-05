// ENS agent names: what h402 publishes for a Hedera account (records, ERC-8004 registration file) and the ens_names cache.
import { sql } from "../../../packages/shared/src/db.ts";
import { NETWORK, PUBLIC_URL, SITE_URL, USDC } from "../../../packages/shared/src/pins.ts";
import { HEDERA_COIN_TYPE, PRICE_KEY, STATUS_KEY, type AgentView, ensChain, erc8004Registry, looksLikeEnsName, resolveAgentCached } from "../../../packages/shared/src/ens.ts";
import { nameRefusal } from "../../../packages/shared/src/buy-by-name.ts";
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

/** Active h402-verified listings paid to `accountId`. */
const listingsOf = (accountId: string) => sql`SELECT l.method, l.url, l.description, l.display_name, l.input_schema, l.price_atomic,
  m.name AS merchant FROM listings l JOIN merchants m ON m.id = l.merchant_id
  WHERE l.pay_to = ${accountId} AND l.status = 'active' AND l.source = 'h402' ORDER BY l.id`;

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

/** Lowest active listing price for the account, as a decimal USD string (com.h402.price-usd). */
export async function priceUsd(accountId: string) {
  const rows = await listingsOf(accountId);
  if (!rows.length) return null;
  const min = rows.reduce((a, r) => (BigInt(r.price_atomic) < a ? BigInt(r.price_atomic) : a), BigInt(rows[0].price_atomic));
  return (Number(min) / 1e6).toString();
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

export async function ensNamesFor(payTos: string[]) {
  if (!payTos.length) return new Map<string, string>();
  const rows = await sql`SELECT pay_to, name FROM ens_names WHERE pay_to IN ${sql(payTos)} AND status <> 'retired'`;
  return new Map(rows.map(r => [r.pay_to as string, r.name as string]));
}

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
  resolve(name: string, agentId: string | null): Promise<AgentView>;
  routes(accountId: string): Promise<Route[]>;
  agentId(name: string): Promise<string | null>;
};
const liveDeps: ServiceDeps = {
  resolve: (name, agentId) => resolveAgentCached(name, { agentId, fresh: true }),
  routes: accountId => sql`SELECT id::text AS id, method, url FROM listings
    WHERE pay_to = ${accountId} AND status = 'active' AND source = 'h402' ORDER BY id` as unknown as Promise<Route[]>,
  agentId: async name => (await sql`SELECT agent_id FROM ens_names WHERE name = ${name}`)[0]?.agent_id ?? null,
};

/**
 * A serviceId passes through. An ENS name is read live on chain and must be verified (name, Hedera account and the
 * account's ENSIP-28 consent agree) and active; then the route at `path` paid to that account is the service.
 */
export async function resolveService(service: string, path?: string, deps: ServiceDeps = liveDeps): Promise<{ serviceId: string; ensName?: string }> {
  const s = service.trim();
  if (!looksLikeEnsName(s)) return { serviceId: s };
  const name = s.toLowerCase();
  const agent = await deps.resolve(name, await deps.agentId(name));
  const refusal = nameRefusal(agent);
  if (refusal) throw new PolicyError(refusal.code, refusal.message);
  const routes = await deps.routes(agent.accountId!);
  const paths = routes.map(r => new URL(r.url).pathname);
  const hit = path ? routes.find(r => new URL(r.url).pathname === path) : routes.length === 1 ? routes[0] : undefined;
  if (!hit) throw new PolicyError("not_found", !routes.length ? `${agent.name} has no active h402 listing`
    : path ? `${agent.name} does not sell ${path}; it sells ${paths.join(", ")}` : `${agent.name} sells ${paths.join(", ")}; pass path`);
  return { serviceId: hit.id, ensName: agent.name };
}
