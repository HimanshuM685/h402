// Signer policy: runs outside the model, before and after signing. Pure functions, unit-tested.
import { NETWORK, SCHEME, TRANSFER_METHOD, USDC } from "../../../packages/shared/src/pins.ts";
import type { Accept, Quote, Signed } from "../../../packages/shared/src/x402buy.ts";

export class PolicyError extends Error {
  constructor(public code: string, message: string) { super(message); }
}

export type ListingTerms = { payTo: string; priceAtomic: bigint };

/** Pick the quote option that satisfies every rule, or throw the first reason found. */
export function checkQuote(quote: Quote, listing: ListingTerms, maxAtomic: bigint, feePayers: Set<string>): Accept {
  const cap = maxAtomic < listing.priceAtomic ? maxAtomic : listing.priceAtomic;
  let reason = new PolicyError("no_option", `no ${SCHEME}/${NETWORK}/${USDC} option in quote`);
  for (const a of quote.accepts) {
    const method = (a.extra as any)?.assetTransferMethod ?? TRANSFER_METHOD;
    if (a.scheme !== SCHEME || a.network !== NETWORK || a.asset !== USDC) continue;
    if (method !== TRANSFER_METHOD) { reason = new PolicyError("bad_method", `transfer method ${method}`); continue; }
    if (a.payTo !== listing.payTo) { reason = new PolicyError("bad_payee", `payTo ${a.payTo} != approved ${listing.payTo}`); continue; }
    if (BigInt(a.amount) > cap) {
      const usd = (n: bigint | string) => `${Number(n) / 1e6} USD`;
      reason = new PolicyError("over_price", BigInt(a.amount) > listing.priceAtomic
        ? `The merchant now asks ${usd(a.amount)}, more than the listed ${usd(listing.priceAtomic)}. Nothing was paid. Search again for the current price.`
        : `This call costs ${usd(a.amount)}, above your max_price of ${usd(maxAtomic)}. Nothing was paid. Retry with a higher max_price if that is acceptable.`);
      continue;
    }
    if (BigInt(a.amount) <= 0n) { reason = new PolicyError("bad_amount", `amount ${a.amount}`); continue; }
    const fp = (a.extra as any)?.feePayer;
    if (!feePayers.has(fp)) { reason = new PolicyError("bad_fee_payer", `feePayer ${fp} not a known facilitator signer`); continue; }
    return a;
  }
  throw reason;
}

/** The signed bytes must move exactly `amount` USDC payer -> payTo and nothing else. */
export function checkSigned(signed: Signed, payer: string, accept: Accept) {
  const { tx } = signed;
  const fail = (m: string) => { throw new PolicyError("bad_transaction", m); };
  if (tx.hasNonTransferOperations) fail("transaction has non-transfer operations");
  if (tx.hbarTransfers.some(t => BigInt(t.amount) !== 0n)) fail("transaction moves HBAR");
  const tokens = Object.keys(tx.tokenTransfers);
  if (tokens.length !== 1 || tokens[0] !== USDC) fail(`unexpected tokens ${tokens.join(",")}`);
  const net = new Map<string, bigint>();
  for (const t of tx.tokenTransfers[USDC]) net.set(t.accountId, (net.get(t.accountId) ?? 0n) + BigInt(t.amount));
  for (const [acct, amt] of net) {
    if (amt === 0n) continue;
    if (acct === payer && amt === -BigInt(accept.amount)) continue;
    if (acct === accept.payTo && amt === BigInt(accept.amount)) continue;
    fail(`unexpected transfer ${acct} ${amt}`);
  }
  if (net.get(payer) !== -BigInt(accept.amount) || net.get(accept.payTo) !== BigInt(accept.amount)) fail("transfer amounts do not match quote");
  return tx.transactionId;
}
