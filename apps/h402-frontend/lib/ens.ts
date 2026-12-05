// Frontend ENS helpers: resolve names through the market /ens API (live chain check, cached), never hard-code names.

import { marketApiUrl } from "./market";

const marketApi = () => marketApiUrl;

/** verified: null when the chain could not be read right now (show "Unknown", never "Unverified"). */
export type EnsLookup = { name: string; alias: string | null; account: string | null; verified: boolean | null };
export type EnsReverse = { account: string; name: string | null };

const ACCOUNT = /^0\.0\.\d{1,19}$/;
const ENS_NAME = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+\.eth$/i;

export const looksLikeEnsName = (value: string) => ENS_NAME.test(value.trim());
export const looksLikeAccount = (value: string) => ACCOUNT.test(value.trim());

/** Short display for a Hedera account or 0x address when no ENS name is known. */
export function shortId(value: string) {
  if (ACCOUNT.test(value)) return value;
  if (/^0x[0-9a-fA-F]{40}$/.test(value)) return `${value.slice(0, 6)}…${value.slice(-4)}`;
  return value.length > 24 ? `${value.slice(0, 10)}…${value.slice(-6)}` : value;
}

export const ensAppUrl = (name: string, chainId = 11155111) =>
  `https://${chainId === 11155111 ? "sepolia." : ""}app.ens.domains/${name}`;

export const ensEtherscanUrl = (name: string, chainId = 11155111) => {
  const host = chainId === 11155111 ? "https://sepolia.etherscan.io" : "https://etherscan.io";
  return `${host}/enslookup-search?search=${encodeURIComponent(name)}`;
};

export const aliasEtherscanUrl = (alias: string, chainId = 11155111) => {
  const host = chainId === 11155111 ? "https://sepolia.etherscan.io" : "https://etherscan.io";
  return `${host}/address/${alias}`;
};

export const hashscanAccountUrl = (account: string, network: "testnet" | "mainnet" = "testnet") =>
  `https://hashscan.io/${network}/account/${encodeURIComponent(account)}`;

export const agentHref = (name: string) => `/agents/${encodeURIComponent(name)}`;

async function ensFetch<T>(path: string, params: Record<string, string>): Promise<T | null> {
  try {
    const url = new URL(path, marketApi());
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    const response = await fetch(url, { next: { revalidate: 60 }, signal: AbortSignal.timeout(8_000) });
    if (!response.ok) return null;
    return await response.json() as T;
  } catch {
    return null;
  }
}

/** Live forward lookup (name → alias + Hedera account). Cached 60s by Next fetch. */
export async function resolveEnsName(name: string): Promise<EnsLookup | null> {
  const cleaned = name.trim().toLowerCase();
  if (!looksLikeEnsName(cleaned)) return null;
  const row = await ensFetch<EnsLookup>("/ens", { name: cleaned });
  return row?.name ? row : null;
}

/** Live reverse lookup (0.0.x → name only when the name still resolves back to it). */
export async function reverseEnsAccount(account: string): Promise<string | null> {
  if (!looksLikeAccount(account)) return null;
  const row = await ensFetch<EnsReverse>("/ens", { account });
  return row?.name ?? null;
}

/** Batch reverse lookups for unique Hedera accounts. Dedupes and runs in parallel; failures become null. */
export async function ensNamesForAccounts(accounts: string[]): Promise<Map<string, string>> {
  const unique = [...new Set(accounts.filter(looksLikeAccount))];
  const pairs = await Promise.all(unique.map(async account => {
    const name = await reverseEnsAccount(account);
    return name ? [account, name] as const : null;
  }));
  return new Map(pairs.filter((p): p is readonly [string, string] => !!p));
}

/** Batch forward lookups for unique ENS names (alias + verified). */
export async function resolveEnsNames(names: string[]): Promise<Map<string, EnsLookup>> {
  const unique = [...new Set(names.map(n => n.trim().toLowerCase()).filter(looksLikeEnsName))];
  const pairs = await Promise.all(unique.map(async name => {
    const row = await resolveEnsName(name);
    return row ? [row.name, row] as const : null;
  }));
  return new Map(pairs.filter((p): p is readonly [string, EnsLookup] => !!p));
}

/** Active agent fleet from the catalog's ensName fields (cheap; no extra RPC beyond listings). */
export function agentsFromListings(listings: { ensName?: string | null; payTo: string; merchant: string; network: string }[]) {
  const byName = new Map<string, { name: string; account: string; merchant: string; network: string }>();
  for (const listing of listings) {
    const name = listing.ensName?.trim().toLowerCase();
    if (!name || !looksLikeEnsName(name) || byName.has(name)) continue;
    byName.set(name, { name, account: listing.payTo, merchant: listing.merchant, network: listing.network });
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Parent label derived from fleet names (e.g. h402agents.eth), never hard-coded. */
export function parentFromAgents(names: string[]) {
  const parents = new Set(names.map(n => n.split(".").slice(1).join(".")).filter(p => p.endsWith(".eth")));
  return parents.size === 1 ? [...parents][0] : null;
}
