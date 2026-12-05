import { mirrorTxId } from "../../../packages/shared/src/mirror.ts";
import { FACILITATOR_URL, hashscanTx, NETWORK, USDC, USDC_DECIMALS } from "../../../packages/shared/src/pins.ts";
import { ourAccounts } from "../../../packages/shared/src/usdc-moves.ts";

export const PUBLIC_EARNINGS_DAYS = 7;
const DAY_MS = 86_400_000;
const PAGE_SIZE = 100;
const MAX_PAGES = 5;
const CACHE_MS = 30_000;
const usd = (amount: bigint) => Number(amount) / 10 ** USDC_DECIMALS;

type LogRow = {
  kind?: string;
  ok?: boolean;
  network?: string;
  asset?: string;
  payer?: string;
  pay_to?: string;
  amount?: string;
  tx_hash?: string;
  created_at?: string;
};
type LogPage = { rows: LogRow[]; nextBefore?: string | null };
type Receipt = { kind: "sale" | "supplier"; amount: bigint; at: number; id: string; test: boolean };
type Earnings = Awaited<ReturnType<typeof compute>>;
const cache = new Map<string, { at: number; value: Promise<Earnings> }>();

export function publicWalletEarnings(account: string) {
  const now = Date.now();
  const start = (Math.floor(now / DAY_MS) - PUBLIC_EARNINGS_DAYS + 1) * DAY_MS;
  const key = `${account}:${start}`;
  const hit = cache.get(key);
  if (hit && now - hit.at < CACHE_MS) return hit.value;
  if (cache.size >= 1000) cache.clear();
  const value = compute(account, start, now);
  cache.set(key, { at: now, value });
  value.catch(() => { if (cache.get(key)?.value === value) cache.delete(key); });
  return value;
}

async function walletLog(account: string, filter: "payTo" | "payer", start: number, signal: AbortSignal) {
  const url = new URL("/api/logs", FACILITATOR_URL);
  url.search = new URLSearchParams({ network: "testnet", limit: String(PAGE_SIZE), [filter]: account }).toString();
  const rows: LogRow[] = [];
  const cursors = new Set<string>();
  for (let i = 0; i < MAX_PAGES; i++) {
    const response = await fetch(url, { signal, redirect: "error" });
    if (!response.ok) throw new Error(`Facilitator log returned ${response.status}`);
    const page: LogPage = await response.json();
    if (!Array.isArray(page?.rows)) throw new Error("Missing facilitator log rows");
    rows.push(...page.rows);
    if (!page.nextBefore || page.rows.some(row => Date.parse(row?.created_at ?? "") < start)) {
      return { rows, partial: false };
    }
    if (typeof page.nextBefore !== "string" || cursors.has(page.nextBefore)) break;
    cursors.add(page.nextBefore);
    url.searchParams.set("before", page.nextBefore);
  }
  return { rows, partial: true };
}

async function compute(account: string, start: number, now: number) {
  const signal = AbortSignal.timeout(9_000);
  const [sales, purchases] = await Promise.all([
    walletLog(account, "payTo", start, signal),
    walletLog(account, "payer", start, signal),
  ]);
  const testAccounts = new Set(ourAccounts());
  const receipts = new Map<string, Receipt>();
  for (const row of [...sales.rows, ...purchases.rows]) {
    if (row?.kind !== "settle" || row.ok !== true || row.network !== NETWORK || row.asset !== USDC) continue;
    if (!row.payer || !row.pay_to || row.payer === row.pay_to || (row.payer !== account && row.pay_to !== account)) continue;
    const at = Date.parse(row.created_at ?? "");
    if (!Number.isFinite(at) || at < start || at > now) continue;
    if (typeof row.amount !== "string" || !/^[0-9]{1,19}$/.test(row.amount)) continue;
    const amount = BigInt(row.amount);
    if (amount === 0n || typeof row.tx_hash !== "string") continue;
    let id: string;
    try { id = mirrorTxId(row.tx_hash); } catch { continue; }
    const kind = row.pay_to === account ? "sale" : "supplier";
    receipts.set(id, { kind, amount, at, id, test: kind === "sale" && testAccounts.has(row.payer) });
  }

  const buckets = Array<bigint>(PUBLIC_EARNINGS_DAYS).fill(0n);
  let salesAtomic = 0n, supplierAtomic = 0n, testSalesAtomic = 0n, sold = 0, bought = 0;
  for (const { kind, amount, at, test } of receipts.values()) {
    if (kind === "sale") {
      sold++;
      salesAtomic += amount;
      if (test) testSalesAtomic += amount;
    } else {
      bought++;
      supplierAtomic += amount;
    }
    buckets[Math.floor((at - start) / DAY_MS)] += kind === "sale" ? amount : -amount;
  }

  const partial = sales.partial || purchases.partial;
  let cumulative = 0n;
  return {
    account, partial, sold, bought, salesUsd: usd(salesAtomic), supplierUsd: usd(supplierAtomic),
    testSalesUsd: usd(testSalesAtomic),
    x402PnlUsd: partial ? null : usd(salesAtomic - supplierAtomic),
    series: partial ? [] : buckets.map((amount, index) => ({
      day: new Date(start + index * DAY_MS).toISOString().slice(0, 10),
      pnlUsd: usd(cumulative += amount),
    })),
    rows: [...receipts.values()].sort((a, b) => b.at - a.at).slice(0, 10).map(({ kind, amount, at, id, test }) => ({
      kind, amountUsd: usd(amount), at, hashscanUrl: hashscanTx(id), test,
    })),
  };
}
