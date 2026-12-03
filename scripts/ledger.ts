// Revenue/cost ledger for the report agent's account over a demo window, reconciled against the mirror node.
// Usage: pnpm ledger [--from ISO] [--to ISO] [--publish]
//   - every on-chain USDC movement becomes a ledger row; every settled DB purchase must match an on-chain debit and vice versa
//   - revenue tagged by counterparty (counterparties table; our own env accounts are 'ours'); only 'outside' counts for the prize
//   - --publish puts ledger.summary {ledgerHash} in the HCS outbox
import { writeFileSync } from "node:fs";
import { sql } from "../packages/shared/src/db.ts";
import { canonical, sha256 } from "../packages/shared/src/canon.ts";
import { enqueue, ledgerEvent } from "../packages/shared/src/events.ts";
import { mirror, mirrorTxId } from "../packages/shared/src/mirror.ts";
import { FACILITATOR_URL, USDC, USDC_DECIMALS, hashscanTx } from "../packages/shared/src/pins.ts";

const arg = (k: string) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
const account = process.env.REPORT_ID!;
const from = new Date(arg("--from") ?? Date.now() - 3 * 86_400_000);
const to = new Date(arg("--to") ?? Date.now());
const HBAR_USD = Number(process.env.HBAR_USD ?? 0.2); // assumption, stated in output
const usd = (atomic: number) => atomic / 10 ** USDC_DECIMALS;
const ts = (d: Date) => (d.getTime() / 1000).toFixed(9);

// Known facilitator fee payers => a transfer they paid for is an x402 settlement.
const facilitators = new Set<string>();
for (const u of [FACILITATOR_URL, ...(process.env.EXTRA_FACILITATOR_URLS ?? "").split(",").filter(Boolean)]) {
  const s: any = await fetch(`${u}/supported`).then(r => r.json()).catch(() => undefined);
  for (const k of s?.kinds ?? []) if (k.extra?.feePayer) facilitators.add(k.extra.feePayer);
}
for (const f of (process.env.KNOWN_FEE_PAYERS ?? "").split(",").filter(Boolean)) facilitators.add(f);

const labels = new Map<string, string>((await sql`SELECT account_id, label FROM counterparties`).map(r => [r.account_id, r.label]));
for (const k of ["OPERATOR_ID", "BUYER_ID", "TESTBUYER_ID", "SUPPLIER_ID", "FEEPAYER_ID"]) {
  const v = process.env[k];
  if (v && !labels.has(v)) labels.set(v, "ours");
}

// 1. pull every transaction touching the account in the window
const txs: any[] = [];
let next: string | undefined = `/api/v1/transactions?account.id=${account}&timestamp=gte:${ts(from)}&timestamp=lte:${ts(to)}&order=asc&limit=100`;
while (next) {
  const page: any = await mirror(next);
  txs.push(...(page?.transactions ?? []));
  next = page?.links?.next ?? undefined;
}

type Row = { kind: string; counterparty?: string; label?: string; amountUsd: number; txId: string; hashscan: string; at: string; matched?: boolean };
const rows: Row[] = [];
let feesTinybar = 0;
for (const t of txs) {
  if (t.result !== "SUCCESS") continue;
  const payer = t.transaction_id.split("-")[0];
  const txId = t.transaction_id;
  const at = new Date(Number(t.consensus_timestamp.split(".")[0]) * 1000).toISOString();
  if (payer === account) feesTinybar += Number(t.charged_tx_fee ?? 0);
  const moves = (t.token_transfers ?? []).filter((x: any) => x.token_id === USDC);
  const mine = moves.filter((x: any) => x.account === account).reduce((a: number, x: any) => a + x.amount, 0);
  if (!mine) continue;
  const other = moves.find((x: any) => x.account !== account && Math.sign(x.amount) === -Math.sign(mine))?.account;
  const viaX402 = facilitators.has(payer);
  const label = labels.get(other) ?? "unlabeled";
  const kind = mine > 0 ? (viaX402 ? "revenue" : label === "ours" ? "subsidy" : "deposit") : (viaX402 ? "supplier_payment" : "other_outflow");
  rows.push({ kind, counterparty: other, label, amountUsd: usd(Math.abs(mine)), txId, hashscan: hashscanTx(txId), at });
}
// HBAR subsidies (our accounts funding the agent's HBAR)
for (const t of txs) {
  if (t.result !== "SUCCESS") continue;
  const credit = (t.transfers ?? []).find((x: any) => x.account === account && x.amount > 0);
  const src = (t.transfers ?? []).find((x: any) => x.amount < 0 && labels.get(x.account) === "ours");
  if (credit && src && t.transaction_id.split("-")[0] === src.account) {
    rows.push({ kind: "subsidy_hbar", counterparty: src.account, label: "ours", amountUsd: (credit.amount / 1e8) * HBAR_USD, txId: t.transaction_id, hashscan: hashscanTx(t.transaction_id), at: t.consensus_timestamp });
  }
}

// 2. reconcile agent spends: DB settled purchases <-> on-chain supplier payments
const [profile] = await sql`SELECT id FROM profiles WHERE hedera_account = ${account}`;
const dbBuys = profile ? await sql`SELECT id, tx_id, amount FROM purchases WHERE profile_id = ${profile.id} AND state = 'settled'
  AND updated_at BETWEEN ${from} AND ${to}` : [];
const dbByTx = new Map(dbBuys.map(p => [mirrorTxId(p.tx_id), p]));
const unmatched: string[] = [];
for (const r of rows.filter(r => r.kind === "supplier_payment" || r.kind === "other_outflow")) {
  r.matched = dbByTx.has(r.txId);
  if (!r.matched) unmatched.push(`on-chain ${r.kind} ${r.txId} has no DB purchase`);
  dbByTx.delete(r.txId);
}
for (const [tx, p] of dbByTx) unmatched.push(`DB purchase ${p.id} (${tx}) not found on-chain for ${account}`);

// 3. totals
const sum = (f: (r: Row) => boolean) => +rows.filter(f).reduce((a, r) => a + r.amountUsd, 0).toFixed(6);
const [inf] = await sql`SELECT coalesce(sum(cost_usd), 0)::float AS usd, count(*)::int AS n FROM agent_costs WHERE account_id = ${account} AND ts BETWEEN ${from} AND ${to}`;
const revenueAll = sum(r => r.kind === "revenue");
const revenueOutside = sum(r => r.kind === "revenue" && r.label === "outside");
const supplier = sum(r => r.kind === "supplier_payment");
const inference = +Number(inf.usd).toFixed(6);
const feesUsd = +((feesTinybar / 1e8) * HBAR_USD).toFixed(6);
const subsidies = sum(r => r.kind.startsWith("subsidy"));
const ledger = {
  account, window: { from: from.toISOString(), to: to.toISOString() }, asset: USDC,
  lines: {
    revenue_outside: revenueOutside, revenue_ours: +(revenueAll - revenueOutside).toFixed(6), revenue_total: revenueAll,
    supplier_payments: supplier,
    inference_offchain_estimate: inference, inference_calls: inf.n,
    fees_hbar_usd: feesUsd, fees_note: `agent-paid HBAR fees at assumed ${HBAR_USD} USD/HBAR; x402 settlement fees are paid by the facilitator`,
    subsidies,
  },
  net_margin: +(revenueAll - supplier - inference - feesUsd).toFixed(6),
  net_margin_outside_only: +(revenueOutside - supplier - inference - feesUsd).toFixed(6),
  rows,
  reconciliation: { onChainRows: rows.length, dbPurchases: dbBuys.length, unmatched },
};
const ledgerHash = sha256(canonical(ledger));

console.table(rows.map(r => ({ kind: r.kind, label: r.label, usd: r.amountUsd, counterparty: r.counterparty, tx: r.hashscan })));
console.log(JSON.stringify({ ...ledger, rows: undefined, ledgerHash }, null, 2));
writeFileSync("ledger.json", JSON.stringify({ ...ledger, ledgerHash }, null, 2));
console.log(unmatched.length ? `\nUNMATCHED: ${unmatched.length}` : "\nreconciliation: zero unmatched rows");

if (process.argv.includes("--publish")) {
  await sql.begin(tx => enqueue(tx as any, ledgerEvent({ periodStart: from.toISOString(), periodEnd: to.toISOString(), ledgerHash })));
  console.log(`ledger.summary queued for HCS (hash ${ledgerHash})`);
}
await sql.end();
process.exit(unmatched.length ? 1 : 0);
