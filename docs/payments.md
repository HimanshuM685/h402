# How a payment works

## The x402 exchange

1. The buyer calls the merchant route. The route answers 402 with a base64 JSON `PAYMENT-REQUIRED` header listing what it accepts.
2. The buyer picks the `exact` / `hedera:testnet` / USDC option and signs a Hedera `TransferTransaction` that moves the quoted amount from its account to the merchant's `payTo`. The quote's `extra.feePayer` names the facilitator account that will pay the network fee.
3. The buyer repeats the request with a `PAYMENT-SIGNATURE` header. The merchant's middleware sends the payment to the facilitator's `POST /verify`, runs the handler, then sends the same payment to `POST /settle`.
4. The facilitator co-signs as fee payer and submits the transaction. The USDC goes directly from buyer to merchant. The merchant may return `PAYMENT-RESPONSE` with the settlement details.

`@x402/express` settles only after the handler returns a 2xx or 3xx status, so a buyer does not pay for a failed call.

## What h402 checks when an agent pays

`callService` in `apps/market/src/signer.ts`:

1. Load the active listing and check the input against its JSON Schema.
2. Work out the purchase ID: sha256 of profile, listing, canonical input, and either the idempotency key or the current 5-minute window (without a key, the previous window is checked too). If that purchase already settled, return the stored receipt and stored result. Nothing is signed again.
3. For wallet-linked agents, check that the owner approved this listing version and that some budget is left.
4. Fetch the live 402 quote and check it (`policy.ts`): network, asset, scheme and transfer method must match the pins; `payTo` must be the payee recorded when the listing was activated; the amount must be no more than `min(max_price, listing price)`; the fee payer must belong to a known facilitator.
5. Reserve the budget and claim the purchase in one transaction (`spent + reserved + amount <= limit`). If that fails, nothing is signed.
6. Sign, then decode the signed bytes and check they move exactly `amount` USDC from the agent to `payTo` and nothing else (no HBAR, no other tokens, no other operations). Store the transaction ID with state `signed` before sending. The transfer also carries the memo `x402v2|h402|<path>`, plus `|ens=<name>` when paid by ENS name. The memo is capped at 100 bytes and the path or name is cut, never the prefix. The memo is not a transfer, so this check does not depend on it.
7. Send the paid request. No redirects; GET input goes in the query string. The receipt always uses the transaction ID h402 signed, not whatever the merchant reports.
8. If the route fails or the result is unclear, the purchase stays `signed` and its budget stays held. A Hedera transaction is valid for at most 180 seconds, so a reconciler checks the mirror node: it settles the purchase if the transfer landed, and releases the budget only once it can no longer land. A retry with the same key waits for this instead of paying twice.

Purchase states: `reserved` → `signed` → `settled`, or `failed` / `released`. A transfer that lands after h402 gave up on it is still recorded as spent.

The reconciler runs at boot, after each purchase starts, and on later database-backed requests. It keeps re-arming every 30 seconds only while some purchase is unfinished.

## Trusted facilitators

h402 accepts a fee payer if one of these facilitators lists it at `/supported`:

- `FACILITATOR_URL` (default `https://hedera.007575.xyz`)
- each URL in `EXTRA_FACILITATOR_URLS` (default `https://facilitator.amnt.io/testnet`)
- any account in `KNOWN_FEE_PAYERS`

The list is cached for 10 minutes. If a fetch fails, the last good answer for that facilitator is kept. If a facilitator has never answered since start-up, the list is incomplete: Agent earnings shows a note and `pnpm ledger` prints a warning instead of quietly treating that facilitator's settlements as ordinary transfers. A merchant chooses where it settles with its own `FACILITATOR_URL`. There is no automatic failover between facilitators.

## The hosted facilitator

Himanshu Malik runs the facilitator at [hedera.007575.xyz](https://hedera.007575.xyz/). It implements x402 v2 `exact` on Hedera testnet, holds its own signing key and HBAR, and publishes a Bazaar of endpoints it has seen. Use the root URL as `FACILITATOR_URL`; the network travels in the payment data. Read the current fee payer from `/supported` instead of copying it from docs. It was `0.0.11722455` when the example payments in [verification.md](verification.md) were made.

h402 still needs its own operator account to create spending wallets and associate USDC, and agent wallets need testnet USDC to spend.

What h402 relies on from the facilitator:

| Item | Value |
|---|---|
| Network | `/supported` advertises `hedera:testnet`, x402 v2 `exact` and the `bazaar` extension. Mainnet is not configured. |
| Asset | Testnet USDC `0.0.429274`, 6 decimals. Payer and payee both need a USDC association. |
| Minimum | 10,000 atomic USDC ($0.01). |
| Transaction | At most 2 HBAR in network fees and a validity window of at most 180 seconds. |
| Rate limits | 120 requests per minute per IP, 30 per payer, 120 per payee, 1,200 overall. Back off on `429` or `503` using `Retry-After`. |
| Failures | Protocol failures can come back as HTTP 200 with `isValid: false` or `success: false`. `settlement_pending` carries a submitted transaction ID: check the mirror node before signing a replacement. |

Endpoints:

| Endpoint | Use |
|---|---|
| `GET /supported`, `GET /assets`, `GET /health` | Capabilities, assets and fee payer health. |
| `POST /verify`, `POST /settle` | Payment verification and settlement (called by the merchant middleware). |
| `GET /discovery/resources?network=hedera:testnet&limit=20&offset=0` | Verified endpoints, paginated in `items`. Filter by `payTo`. `limit` is capped at 100. |
| `GET /discovery/search?query=report` | Keyword search. Results are in `resources`. |
| `POST /discovery/register` | Register endpoints up front. |
| `GET /api/bazaar?network=testnet`, `GET /api/bazaar/:payTo?network=testnet` | Merchant names, websites, icons, listings and settlement stats. Human pages are under `/bazaar`. |
| `GET /api/stats`, `GET /api/logs`, `/logs` | Totals and per-payment records with HashScan links. Keep totals separate by asset. |
| `GET /api/registry` | The facilitator's HCS-2 registry topic. This is separate from h402's audit topic. |

Upstream references: [overview](https://hedera.007575.xyz/docs), [payment flow](https://hedera.007575.xyz/docs/how-it-works), [merchant quickstart](https://hedera.007575.xyz/docs/quickstart-merchant), [network reference](https://hedera.007575.xyz/docs/network-reference), [limits](https://hedera.007575.xyz/docs/limits), [API reference](https://hedera.007575.xyz/docs/api-reference), [self-hosting](https://hedera.007575.xyz/docs/self-host).

The agent-facing version of this page, with payment header formats and troubleshooting steps, is [apps/market/docs/facilitator.md](../apps/market/docs/facilitator.md).
