# Hedera x402 facilitator and explorer

Reference for an agent: how h402 pays through the hosted facilitator at https://hedera.007575.xyz on Hedera testnet. Use it to explain the protocol, build a merchant paywall, or diagnose a payment.

Quick facts: x402 v2, scheme `exact`, network `hedera:testnet`, asset USDC `0.0.429274` (6 decimals), minimum 0.01 USDC (10,000 atomic units). The facilitator pays the HBAR fee; USDC moves straight from buyer to merchant.

## Payment flow

1. The buyer requests the merchant endpoint. A paywalled endpoint responds with HTTP 402 and a base64 JSON `PAYMENT-REQUIRED` header containing its resource and accepted payment terms.
2. The h402 buyer uses x402 v2 `exact` on `hedera:testnet`. It selects HTS USDC `0.0.429274` (six decimals, so 10,000 atomic units is 0.01 USDC) and checks the quote against the approved listing, including `payTo`, the amount, and the sponsored `extra.feePayer`. Its signing scheme uses a Hedera `TransferTransaction` with asset transfer method `cryptoTransfer`. The spending wallet needs a USDC association and sufficient balance.
3. The buyer signs the debit and retries the same request with `PAYMENT-SIGNATURE`. The merchant sends the payment to the facilitator’s `POST /verify` with the selected requirements. Successful verification does not settle or charge the payment.
4. After running the handler, the merchant sends the same payment to `POST /settle`. The facilitator co-signs as HBAR fee payer and submits the transaction. The merchant receives the USDC directly from the buyer. The response may include `PAYMENT-RESPONSE` with settlement details. h402 keeps its signed transaction ID and checks the mirror node when the outcome is unclear.

Use the facilitator root URL as `FACILITATOR_URL`; the network is in the payment data. Read the current fee-payer account from `GET /supported` instead of copying example accounts from documentation. This deployment documents a minimum of 0.01 USDC for USDC payments. A route priced below that can fail settlement or activation.

## Facilitator endpoints

| Endpoint | What to use it for |
| --- | --- |
| `GET /supported` | Live x402 versions, schemes, network identifiers, facilitator signers, and extension support |
| `GET /assets` | Supported assets, decimals, and whether the token requires association |
| `GET /health` | Facilitator network configuration and fee payer health |
| `POST /verify` | Validate a signed payment against the selected requirements |
| `POST /settle` | Submit the authorized payment. Preserve its transaction ID when settlement is pending |
| `GET /discovery/resources` and `GET /discovery/search?query=<keyword>` | Browse or search Bazaar records and read their advertised terms and extensions |
| `POST /discovery/register` | Request facilitator registration. A Bazaar listing is separate from activation in h402 |
| `GET /api/bazaar?network=testnet` | Merchant summaries grouped by the payout account |
| `GET /api/bazaar/<payTo>?network=testnet` | A merchant’s endpoints and recent activity |
| `GET /api/logs?network=testnet&limit=10` | Recent settlement records and sponsored fees. Filter by `payTo` for credits or `payer` for debits. Pass `nextBefore` back as `before` for older records. |

Both payment POSTs take JSON with top-level `x402Version: 2`, `paymentPayload` (the decoded `PAYMENT-SIGNATURE` object), and `paymentRequirements` (the exact offer the buyer accepted). The payment payload carries the merchant resource, the accepted offer, and `payload.transaction`, a base64 payer-signed Hedera transfer. The requirements carry the scheme, network, asset, atomic amount, merchant account, timeout, and facilitator fee payer. Use the matching SDK types when writing a merchant integration.

A verification response indicates whether the payment is valid. Settlement returns a status and transaction ID. If it returns `errorReason: "settlement_pending"` with a transaction ID, keep it for mirror lookup before attempting another payment.

Merchant setup uses `@x402/express` and the Hedera exact scheme. Publish Bazaar metadata describing the method, route, price, display names, request schema, and sample response. Use `discover_facilitator_services` to find testnet USDC candidates in the live Bazaar and `search_services` to find payable h402 listings. Confirm the live terms before signing.

## Verify a payment

- Use the `hashscanUrl` link from the receipt or look up the transaction in the Hedera testnet mirror API at `https://testnet.mirrornode.hedera.com/api/v1/transactions/<id>`. The mirror REST ID uses `shard.realm.account-seconds-nanos`; the SDK can display `shard.realm.account@seconds.nanos`.
- Check the consensus result and the USDC token transfers. The expected agent account must debit the same amount the listed merchant receives, and the transaction’s HBAR fee payer should match the facilitator quoted by the merchant.
- A missing mirror result can mean indexing delay. For a pending or ambiguous h402 purchase, retry with the original idempotency key. h402 preserves the reservation while the signed transaction can still settle.
- For invalid signatures, unsuitable fee payers, or max-transaction-fee errors, compare the signed transfer and network with the original quote and fresh `/supported` data. For low amounts or unsupported assets, check the deployment’s asset list and minimum before retrying.

Reference sources: [Payment flow](https://hedera.007575.xyz/docs/how-it-works), [API reference](https://hedera.007575.xyz/docs/api-reference), [Bazaar docs](https://hedera.007575.xyz/docs/bazaar), [Network reference](https://hedera.007575.xyz/docs/network-reference).
