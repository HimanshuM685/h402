// Hedera mirror node REST helpers (testnet).
import { MIRROR } from "./pins.ts";

export async function mirror<T = any>(path: string): Promise<T | undefined> {
  const r = await fetch(`${MIRROR}${path}`, { signal: AbortSignal.timeout(15_000) });
  if (r.status === 404) return undefined;
  if (!r.ok) throw new Error(`mirror ${path}: HTTP ${r.status}`);
  return r.json() as Promise<T>;
}

/** "0.0.5@1700000000.000000123" or "0.0.5-1700000000-000000123" -> mirror form "0.0.5-1700000000-000000123". */
export const mirrorTxId = (id: string) => {
  const m = id.match(/^(\d+\.\d+\.\d+)[@-](\d+)[.-](\d+)$/);
  if (!m) throw new Error(`bad transaction id ${id}`);
  return `${m[1]}-${m[2]}-${m[3].padStart(9, "0")}`;
};

/** The consensus record for a transaction id, or undefined if the mirror has not seen it. */
export async function getTx(id: string) {
  const r = await mirror<{ transactions: any[] }>(`/api/v1/transactions/${mirrorTxId(id)}`);
  return r?.transactions?.find(t => !t.scheduled) ?? r?.transactions?.[0];
}

export async function tokenBalance(account: string, token: string): Promise<bigint> {
  const r = await mirror<{ tokens: { token_id: string; balance: number }[] }>(`/api/v1/accounts/${account}/tokens?token.id=${token}`);
  return BigInt(r?.tokens?.[0]?.balance ?? 0);
}

export async function hbarBalance(account: string): Promise<bigint> {
  const r = await mirror<{ balance: { balance: number } }>(`/api/v1/accounts/${account}`);
  return BigInt(r?.balance?.balance ?? 0);
}

type MirrorAccount = { account: string; evm_address: string | null; key: { _type: string; key: string } | null };

/** The account whose EVM alias is `evm` (0x…), or undefined when the mirror has none (404). */
export const accountByEvm = (evm: string) => mirror<MirrorAccount>(`/api/v1/accounts/${evm.toLowerCase()}`);
export const accountsByPublicKey = async (key: string) =>
  (await mirror<{ accounts: MirrorAccount[] }>(`/api/v1/accounts?account.publickey=${key}&limit=25`))?.accounts ?? [];

/**
 * Hedera account for an EVM alias, guarded against one key controlling several accounts: exactly one account with
 * that key must carry the alias. Undefined when the alias is unknown.
 */
export async function payToFromEvm(evm: string): Promise<{ accountId: string; warnings: string[] } | undefined> {
  const a = await accountByEvm(evm);
  if (!a) return undefined;
  if (!a.key?.key) return { accountId: a.account, warnings: [] };
  const all = await accountsByPublicKey(a.key.key);
  const match = all.filter(x => x.evm_address?.toLowerCase() === evm.toLowerCase());
  if (match.length !== 1) throw new Error(`alias ${evm} maps to ${match.length} accounts with its key: ${all.map(x => x.account).join(", ")}`);
  return { accountId: match[0].account, warnings: all.length > 1 ? [`key also controls ${all.filter(x => x !== match[0]).map(x => x.account).join(", ")}`] : [] };
}
