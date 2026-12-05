// One classification of an account's USDC movements, shared by the agent earnings view and scripts/ledger.ts.
import { USDC } from "./pins.ts";

export const DEFAULT_HBAR_USD = 0.2;
/** USD per HBAR: HBAR_USD, or the stated default (assumed = true). */
export function hbarUsd() {
  const configured = Number(process.env.HBAR_USD);
  return configured > 0 && Number.isFinite(configured) ? { rate: configured, assumed: false } : { rate: DEFAULT_HBAR_USD, assumed: true };
}

/** h402's own accounts from env: the five built-ins plus OWN_ACCOUNTS (comma list). */
export const ourAccounts = () => [
  process.env.OPERATOR_ID, process.env.TESTBUYER_ID, process.env.REPORT_ID, process.env.SUPPLIER_ID, process.env.QUOTE_ID,
  ...(process.env.OWN_ACCOUNTS ?? "").split(",").map(a => a.trim()),
].filter((a): a is string => !!a);

export type MirrorTx = {
  transaction_id: string; result: string; consensus_timestamp: string; charged_tx_fee?: number | null;
  token_transfers?: { account: string; token_id: string; amount: number }[];
};

export type UsdcMove = {
  payer: string;
  /** Fee paid by `account` (failed transactions still pay). */
  feeTinybar: bigint;
  /** Net USDC (atomic) for `account`; 0n when nothing moved or the transaction failed. */
  net: bigint;
  counterparty?: string;
  /** Exact two-party transfer whose fee was paid by a known facilitator: an x402 settlement. */
  settlement: boolean;
  /** Same exact two-party shape, but paid by a third party not in the known fee payers (rotated or unreachable facilitator). */
  unknownFeePayer: boolean;
};

export function classifyUsdc(tx: MirrorTx, account: string, feePayers: Set<string>): UsdcMove {
  const payer = tx.transaction_id.split("-")[0];
  const feeTinybar = payer === account ? BigInt(tx.charged_tx_fee ?? 0) : 0n;
  const none = { payer, feeTinybar, net: 0n, settlement: false, unknownFeePayer: false };
  if (tx.result !== "SUCCESS") return none;
  const moves = (tx.token_transfers ?? []).filter(m => m.token_id === USDC);
  const net = moves.filter(m => m.account === account).reduce((s, m) => s + BigInt(m.amount), 0n);
  if (!net) return none;
  const other = moves.find(m => m.account !== account && (m.amount > 0) === (net < 0n));
  const exact = moves.length === 2 && !!other && BigInt(other.amount) === -net;
  const thirdParty = payer !== account && payer !== other?.account;
  return {
    payer, feeTinybar, net, counterparty: other?.account,
    settlement: exact && feePayers.has(payer),
    unknownFeePayer: exact && thirdParty && !feePayers.has(payer),
  };
}
