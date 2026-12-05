import { sql } from "../../../packages/shared/src/db.ts";
import { feePayersComplete, knownFeePayers } from "../../../packages/shared/src/facilitators.ts";
import { mirror } from "../../../packages/shared/src/mirror.ts";
import { hashscanTx, USDC_DECIMALS } from "../../../packages/shared/src/pins.ts";
import { classifyUsdc, hbarUsd, ourAccounts, type MirrorTx } from "../../../packages/shared/src/usdc-moves.ts";
import type { Profile } from "./signer.ts";

const DAYS = 7;
const MAX_PAGES = 3;
const PAGE_SIZE = 100;
const CACHE_MS = 15_000;
const usd = (amount: bigint) => Number(amount) / 10 ** USDC_DECIMALS;
const timestamp = (date: Date) => (date.getTime() / 1000).toFixed(3);

type Page = { transactions: MirrorTx[]; links?: { next?: string | null } };
type EntryKind = "sale" | "testSale" | "supplier" | "otherIncoming" | "otherOutgoing";
type Earnings = Awaited<ReturnType<typeof compute>>;

// Short per-account cache: each load costs up to MAX_PAGES + 1 sequential mirror requests.
const cache = new Map<string, { at: number; value: Promise<Earnings> }>();
export function agentEarnings(profile: Profile) {
  const account = profile.hedera_account;
  if (!account) return Promise.resolve(null);
  const hit = cache.get(account);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
  if (cache.size > 1000) cache.clear();
  const value = compute(profile, account);
  cache.set(account, { at: Date.now(), value });
  value.catch(() => cache.delete(account));
  return value;
}

async function compute(profile: Profile, account: string) {
  const to = new Date();
  const from = new Date(to.getTime() - DAYS * 86_400_000);
  const [payers, labels, owner, [costs]] = await Promise.all([
    knownFeePayers(),
    sql<{ account_id: string; label: string }[]>`SELECT account_id, label FROM counterparties WHERE label IN ('ours', 'outside')`,
    sql<{ account: string }[]>`SELECT account FROM wallet_identities WHERE profile_id = ${profile.id}`,
    // No upper bound: ts comes from the database clock, `to` from this host's.
    sql<{ usd: string; calls: number }[]>`SELECT coalesce(sum(cost_usd), 0)::text AS usd, count(*)::int AS calls
      FROM agent_costs WHERE account_id = ${account} AND ts >= ${from}`,
  ]);
  if (!payers.size) throw new Error("Facilitator fee payers unavailable");
  const notes: string[] = [];
  if (!feePayersComplete()) notes.push("A facilitator could not be reached, so some x402 payments may be listed as other transfers.");
  const internal = new Set([
    ...owner.map(row => row.account.split(":").at(-1)), ...ourAccounts(),
    ...labels.filter(row => row.label === "ours").map(row => row.account_id),
  ]);
  const outside = new Set(labels.filter(row => row.label === "outside").map(row => row.account_id));

  let next: string | null = `/api/v1/transactions?account.id=${account}&timestamp=gte:${timestamp(from)}&timestamp=lte:${timestamp(to)}&order=desc&limit=${PAGE_SIZE}`;
  const rows: { kind: EntryKind; amountUsd: number; outside: boolean; at: number; hashscanUrl: string }[] = [];
  const totals = { sale: 0n, testSale: 0n, supplier: 0n, otherIncoming: 0n, otherOutgoing: 0n, outside: 0n };
  const settledCalls = { sold: 0, testSold: 0, bought: 0 };
  let feesTinybar = 0n, unknownPayer = 0, partial = false;
  for (let pageIndex = 0; next; pageIndex++) {
    const page: Page | undefined = await mirror<Page>(next);
    if (!Array.isArray(page?.transactions)) throw new Error("Missing transaction history");
    // The mirror sends a next link whenever a page is full; one more page tells whether anything is left.
    if (pageIndex === MAX_PAGES) { partial = page.transactions.length > 0; break; }
    for (const tx of page.transactions) {
      const move = classifyUsdc(tx, account, payers);
      feesTinybar += move.feeTinybar;
      if (!move.net) continue;
      if (move.unknownFeePayer) unknownPayer++;
      const testSale = move.settlement && internal.has(move.counterparty);
      const kind: EntryKind = move.net < 0n ? (move.settlement ? "supplier" : "otherOutgoing")
        : !move.settlement ? "otherIncoming" : testSale ? "testSale" : "sale";
      const amount = move.net < 0n ? -move.net : move.net;
      const confirmedOutside = kind === "sale" && !!move.counterparty && outside.has(move.counterparty);
      totals[kind] += amount;
      if (kind === "sale") settledCalls.sold++;
      if (kind === "testSale") settledCalls.testSold++;
      if (kind === "supplier") settledCalls.bought++;
      if (confirmedOutside) totals.outside += amount;
      if (rows.length < 10) rows.push({ kind, amountUsd: usd(amount), outside: confirmedOutside,
        at: Number(tx.consensus_timestamp) * 1000, hashscanUrl: hashscanTx(tx.transaction_id) });
    }
    next = page.links?.next ?? null;
  }
  if (unknownPayer) notes.push(`${unknownPayer} transfer${unknownPayer === 1 ? " has" : "s have"} the x402 shape but a fee payer no facilitator lists; counted as other transfers.`);

  const recordedCostsUsd = Number(costs.usd);
  const feesHbar = Number(feesTinybar) / 1e8;
  const rate = hbarUsd();
  const feeCostUsd = feesHbar * rate.rate;
  // Supplier payments also serve test and team sales, so both kinds of sale count as revenue.
  const x402PnlUsd = partial ? null : usd(totals.sale + totals.testSale - totals.supplier);
  const marginUsd = x402PnlUsd === null ? null : x402PnlUsd - recordedCostsUsd - feeCostUsd;
  return {
    days: DAYS, partial, maxTransactions: MAX_PAGES * PAGE_SIZE, notes,
    salesUsd: usd(totals.sale), outsideSalesUsd: usd(totals.outside),
    testSalesUsd: usd(totals.testSale), supplierUsd: usd(totals.supplier), otherIncomingUsd: usd(totals.otherIncoming),
    otherOutgoingUsd: usd(totals.otherOutgoing), recordedCostsUsd, costEntries: costs.calls, feesHbar, feeCostUsd,
    hbarUsd: rate.rate, hbarUsdAssumed: rate.assumed, settledCalls, x402PnlUsd, marginUsd, rows,
  };
}
