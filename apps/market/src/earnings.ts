import { sql } from "../../../packages/shared/src/db.ts";
import { knownFeePayers } from "../../../packages/shared/src/facilitators.ts";
import { mirror } from "../../../packages/shared/src/mirror.ts";
import { hashscanTx, USDC, USDC_DECIMALS } from "../../../packages/shared/src/pins.ts";
import type { Profile } from "./signer.ts";

const DAYS = 7;
const MAX_PAGES = 3;
const usd = (amount: bigint) => Number(amount) / 10 ** USDC_DECIMALS;
const timestamp = (date: Date) => (date.getTime() / 1000).toFixed(3);

type Transfer = { account: string; token_id: string; amount: number };
type Transaction = {
  consensus_timestamp: string;
  transaction_id: string;
  result: string;
  charged_tx_fee: number;
  token_transfers?: Transfer[];
};
type Page = { transactions: Transaction[]; links?: { next?: string | null } };
type EntryKind = "sale" | "testSale" | "supplier" | "otherIncoming" | "otherOutgoing";

export async function agentEarnings(profile: Profile) {
  const account = profile.hedera_account;
  if (!account) return null;
  const to = new Date();
  const from = new Date(to.getTime() - DAYS * 86_400_000);
  const [payers, labels, owner, [costs]] = await Promise.all([
    knownFeePayers(),
    sql<{ account_id: string; label: string }[]>`SELECT account_id, label FROM counterparties`,
    sql<{ account: string }[]>`SELECT account FROM wallet_identities WHERE profile_id = ${profile.id}`,
    sql<{ usd: string; calls: number }[]>`SELECT coalesce(sum(cost_usd), 0)::text AS usd, count(*)::int AS calls
      FROM agent_costs WHERE account_id = ${account} AND ts BETWEEN ${from} AND ${to}`,
  ]);
  if (!payers.size) throw new Error("Facilitator fee payers unavailable");
  const internal = new Set([
    ...owner.map(row => row.account.split(":").at(-1)),
    process.env.TESTBUYER_ID, process.env.OPERATOR_ID, process.env.REPORT_ID, process.env.SUPPLIER_ID,
    ...labels.filter(row => row.label === "ours" || row.label === "subsidy_funded").map(row => row.account_id),
  ]);
  const outside = new Set(labels.filter(row => row.label === "outside").map(row => row.account_id));

  let next: string | null = `/api/v1/transactions?account.id=${account}&timestamp=gte:${timestamp(from)}&timestamp=lte:${timestamp(to)}&order=desc&limit=100`;
  const rows: { kind: EntryKind; amountUsd: number; outside: boolean; at: number; hashscanUrl: string }[] = [];
  const totals = { sale: 0n, testSale: 0n, supplier: 0n, otherIncoming: 0n, otherOutgoing: 0n, outside: 0n };
  const settledCalls = { sold: 0, bought: 0 };
  let feesTinybar = 0n;
  for (let pageIndex = 0; next && pageIndex < MAX_PAGES; pageIndex++) {
    const page: Page | undefined = await mirror<Page>(next);
    if (!Array.isArray(page?.transactions)) throw new Error("Missing transaction history");
    for (const tx of page.transactions) {
      const payer = tx.transaction_id.split("-")[0];
      if (payer === account) feesTinybar += BigInt(tx.charged_tx_fee);
      if (tx.result !== "SUCCESS") continue;
      const transfers = (tx.token_transfers ?? []).filter(move => move.token_id === USDC);
      const net = transfers.filter(move => move.account === account).reduce((sum, move) => sum + BigInt(move.amount), 0n);
      if (!net) continue;
      const other = transfers.find(move => move.account !== account);
      // A known facilitator and a matching two-party USDC transfer identify the exact-payment pattern.
      const settlement = payers.has(payer) && transfers.length === 2 && other && BigInt(other.amount) === -net;
      const testSale = settlement && internal.has(other.account);
      const kind: EntryKind = net < 0n ? (settlement ? "supplier" : "otherOutgoing")
        : !settlement ? "otherIncoming" : testSale ? "testSale" : "sale";
      const amount = net < 0n ? -net : net;
      const confirmedOutside = kind === "sale" && other !== undefined && outside.has(other.account);
      totals[kind] += amount;
      if (kind === "sale") settledCalls.sold++;
      if (kind === "supplier") settledCalls.bought++;
      if (confirmedOutside) totals.outside += amount;
      if (rows.length < 10) rows.push({ kind, amountUsd: usd(amount), outside: confirmedOutside,
        at: Number(tx.consensus_timestamp) * 1000, hashscanUrl: hashscanTx(tx.transaction_id) });
    }
    next = page.links?.next ?? null;
  }

  const recordedCostsUsd = Number(costs.usd);
  const feesHbar = Number(feesTinybar) / 1e8;
  const configuredRate = Number(process.env.HBAR_USD);
  const hbarUsd = configuredRate > 0 && Number.isFinite(configuredRate) ? configuredRate : null;
  const feeCostUsd = feesHbar === 0 ? 0 : hbarUsd === null ? null : feesHbar * hbarUsd;
  const x402PnlUsd = next ? null : usd(totals.sale - totals.supplier);
  const marginUsd = x402PnlUsd === null ? null : x402PnlUsd - recordedCostsUsd - (feeCostUsd ?? 0);
  return {
    days: DAYS, partial: next !== null, salesUsd: usd(totals.sale), outsideSalesUsd: usd(totals.outside),
    testSalesUsd: usd(totals.testSale), supplierUsd: usd(totals.supplier), otherIncomingUsd: usd(totals.otherIncoming),
    otherOutgoingUsd: usd(totals.otherOutgoing), recordedCostsUsd, costEntries: costs.calls, feesHbar, feeCostUsd,
    settledCalls, x402PnlUsd, marginUsd, rows,
  };
}
