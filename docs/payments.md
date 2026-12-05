# How a payment works

**What this is:** what happens on the wire during an x402 payment, what h402 checks before it signs, and what h402 relies on from the facilitator.
**Who it is for:** developers who want to trust or debug a payment.

## The x402 exchange

1. **Ask.** The buyer calls the merchant route. It answers 402 with a `PAYMENT-REQUIRED` header (base64 JSON) listing what it accepts.
2. **Sign.** The buyer picks the `exact` / `hedera:testnet` / USDC option and signs a Hedera `TransferTransaction` that moves the quoted amount to the merchant's `payTo`. The quote's `extra.feePayer` names the facilitator account that pays the network fee.
3. **Pay.** The buyer repeats the request with a `PAYMENT-SIGNATURE` header. The merchant sends the payment to the facilitator's `POST /verify`, runs the handler, then sends it to `POST /settle`.
4. **Settle.** The facilitator co-signs as fee payer and submits. The USDC goes straight from buyer to merchant. The merchant may return `PAYMENT-RESPONSE` with the settlement details.

`@x402/express` settles only after the handler returns 2xx or 3xx, so a buyer does not pay for a failed call.

## What h402 checks before an agent pays

From `callService` in `apps/market/src/signer.ts`:

1. **Input.** Load the active listing and check the input against its JSON Schema.
2. **Purchase ID.** sha256 of profile, listing, canonical input, and the idempotency key (or the current 5-minute window; without a key the previous window is checked too). Already settled? Return the stored receipt and result. Nothing is signed.
3. **Owner rules.** For wallet-linked agents: the listing is not blocked and some budget is left.
4. **Live quote** (`policy.ts`). Network, asset, scheme and transfer method match the pins. `payTo` is the payee recorded at activation. Amount is at most `min(max_price, listing price)`. The fee payer belongs to a known facilitator.
5. **Reserve.** Reserve the budget and claim the purchase in one transaction (`spent + reserved + amount <= limit`). If that fails, nothing is signed.
6. **Sign and check the bytes.** Decode the signed transaction: it must move exactly `amount` USDC from the agent to `payTo` and nothing else (no HBAR, no other tokens). Store its ID as `signed` before sending. The memo is `x402v2|h402|<path>`, plus `|ens=<name>` when paid by name (capped at 100 bytes; the path or name is cut, never the prefix).
7. **Send.** No redirects. GET input goes in the query string. The receipt uses the transaction ID h402 signed, not what the merchant reports.
8. **Reconcile.** If the route fails or the result is unclear, the purchase stays `signed` and its budget stays held. A Hedera transaction is valid for at most 180 seconds. A reconciler checks the mirror node: it settles the purchase if the transfer landed, and releases the budget only once it can no longer land. A retry with the same key waits instead of paying twice.

Purchase states: `reserved` → `signed` → `settled`, or `failed` / `released`. A transfer that lands after h402 gave up on it is still recorded as spent. The reconciler runs at boot, after each purchase starts and on later database requests, re-arming every 30 seconds only while a purchase is unfinished.

## Trusted facilitators

h402 accepts a fee payer if one of these lists it at `/supported`:

- `FACILITATOR_URL` (default `https://hedera.007575.xyz`)
- each URL in `EXTRA_FACILITATOR_URLS` (default `https://facilitator.amnt.io/testnet`)
- any account in `KNOWN_FEE_PAYERS`

The list is cached for 10 minutes; on a failed fetch the last good answer is kept. If a facilitator has never answered since start-up, Agent earnings shows a note and `pnpm ledger` prints a warning. A merchant picks where it settles with its own `FACILITATOR_URL`. There is no automatic failover.

## The hosted facilitator

Himanshu Malik runs the facilitator at [hedera.007575.xyz](https://hedera.007575.xyz/). It implements x402 v2 `exact` on Hedera testnet, holds its own signing key and HBAR, and keeps a Bazaar of endpoints it has seen. Use the root URL as `FACILITATOR_URL`; the network is in the payment data. Read the current fee payer from `/supported`, not from docs. It was `0.0.11722455` for the payments in [verification.md](verification.md).

h402 still needs its own operator account to create spending wallets, and agent wallets need testnet USDC.

| Item | Value |
|---|---|
| Network | `/supported` advertises `hedera:testnet`, x402 v2 `exact` and the `bazaar` extension. No mainnet. |
| Asset | Testnet USDC `0.0.429274`, 6 decimals. Payer and payee both need a USDC association. |
| Minimum | 10,000 atomic USDC ($0.01). |
| Transaction | At most 2 HBAR in fees, validity window at most 180 seconds. |
| Rate limits | 120 requests/minute per IP, 30 per payer, 120 per payee, 1,200 overall. Back off on `429`/`503` using `Retry-After`. |
| Failures | Can come back as HTTP 200 with `isValid: false` or `success: false`. `settlement_pending` carries a submitted transaction ID: check the mirror node before signing again. |

| Endpoint | Use |
|---|---|
| `GET /supported`, `GET /assets`, `GET /health` | Capabilities, assets, fee payer health. |
| `POST /verify`, `POST /settle` | Called by the merchant middleware. |
| `GET /discovery/resources?network=hedera:testnet&limit=20&offset=0` | Verified endpoints in `items`. Filter by `payTo`. `limit` up to 100. |
| `GET /discovery/search?query=report` | Keyword search. Results in `resources`. |
| `POST /discovery/register` | Register endpoints up front. |
| `GET /api/bazaar?network=testnet`, `GET /api/bazaar/:payTo?network=testnet` | Merchants, listings and settlement stats. Human pages under `/bazaar`. |
| `GET /api/stats`, `GET /api/logs`, `/logs` | Totals and per-payment records with HashScan links. Keep totals separate by asset. |
| `GET /api/registry` | The facilitator's own HCS-2 registry topic (not h402's audit topic). |

Upstream docs: [overview](https://hedera.007575.xyz/docs), [payment flow](https://hedera.007575.xyz/docs/how-it-works), [merchant quickstart](https://hedera.007575.xyz/docs/quickstart-merchant), [network reference](https://hedera.007575.xyz/docs/network-reference), [limits](https://hedera.007575.xyz/docs/limits), [API reference](https://hedera.007575.xyz/docs/api-reference), [self-hosting](https://hedera.007575.xyz/docs/self-host).

The agent version of this page, with header formats and troubleshooting: [apps/market/docs/facilitator.md](../apps/market/docs/facilitator.md).
