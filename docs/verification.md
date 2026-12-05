# Checking the work

## Tests

```bash
pnpm test                    # unit tests; DB tests run only when DATABASE_URL is set
RUN_TESTNET=1 pnpm test      # also runs the 10-parallel wallet creation test (needs OPERATOR_ID/OPERATOR_KEY)
```

The tests cover the signer policy, the merchant middleware settling only after a successful handler, purchase idempotency and budget reservation, Bazaar import, wallet sign-in and MCP access, the public MCP, network checks and the laptop relay. CI runs the tests, both typechecks and the frontend build on every push to `main` and every pull request (`.github/workflows/ci.yml`).

## The HCS audit trail

The market posts an event to an HCS topic for every listing change and every settled payment. Events are written to an `outbox` table in the same database transaction as the change itself, then published by a worker that retries with backoff. Events never contain request inputs, responses, emails or login details, and each is capped at 1 KiB.

| Event | Sent when |
|---|---|
| `listing.published` | A listing goes active for the first time (verified or imported from the Bazaar). |
| `listing.updated` | An active listing's terms change and it is activated again. |
| `listing.disabled` | A merchant disables a listing, or a Bazaar import disappears. |
| `payment.settled` | An agent purchase or an activation test purchase settles. Carries the listing, transaction ID, asset and amount. |
| `agent.identity.published` | The wallet owner opts into publishing the agent's HCS-14 UAID and spending account. The agent's public record links the exact mirror message. |
| `ledger.summary` | `pnpm ledger --publish` posts the hash of a report-agent ledger. |

Where to look:

- Topic ID: `HCS_TOPIC_ID` in the deployment's `.env` (written by bootstrap). TODO: add the hosted deployment's topic ID here and in the README.
- `GET /audit` on the market returns the topic ID, its HashScan link, and the last published sequence number. Live: [api.h402.007575.xyz/audit](https://api.h402.007575.xyz/audit).
- `GET /listings` returns the topic in an `X-HCS-Topic` header.

To check the topic against the chain:

```bash
pnpm verify:hcs [topicId]
```

It reads every message from the mirror node and checks each `payment.settled` against its transaction. It exits 1 on a mismatch or a gap in sequence numbers.

## Example settlements

Payments through the hosted facilitator (fee payer `0.0.11722455`):

- `/report`, 0.05 USDC: [0.0.11722455@1796420589.895249178](https://hashscan.io/testnet/transaction/0.0.11722455%401796420589.895249178)
- `/search`, 0.01 USDC: [0.0.11722455@1796423061.384750657](https://hashscan.io/testnet/transaction/0.0.11722455%401796423061.384750657)
- `/extract`, 0.01 USDC: [0.0.11722455@1796420575.536834634](https://hashscan.io/testnet/transaction/0.0.11722455%401796420575.536834634)
- `/search` bought by the report agent with its earnings: [0.0.11722455@1796420594.346157792](https://hashscan.io/testnet/transaction/0.0.11722455%401796420594.346157792)

All settlements are on the [facilitator logs](https://hedera.007575.xyz/logs) and in the Live activity panel on [/marketplace](https://h402.007575.xyz/marketplace).

To check one yourself, open the receipt's `hashscanUrl` or query `https://testnet.mirrornode.hedera.com/api/v1/transactions/<id>`. The agent account should be debited the same USDC amount the merchant receives, and the HBAR fee payer should be the facilitator from the quote. A missing result can just be mirror node lag.

## The report agent's books

For a wallet-connected agent, open **Agent settings → Agent earnings**. It reads confirmed USDC transfers from the mirror node and looks for the exact-payment pattern from known facilitator fee payers. Sales from configured test, owner, and team accounts appear separately. Sales from buyers labeled `outside` in `counterparties` have their own subtotal. Use the agent's spending account as the seller payout address to see both sides of the activity.

The dashboard shows the last seven days, up to 300 Hedera transactions. Counts are settled x402 calls sold (excluding known team and test sales) and bought. x402 P&L subtracts supplier payments from sales. Funding transfers are separate. Margin after recorded costs also subtracts entries in `agent_costs`. Set `HBAR_USD` to convert wallet-paid network fees for that figure. The dashboard shows the actual fee in HBAR. Partial history omits both calculations.

The report agent (`apps/report-agent`) is a package agent: it sells `/report` for `REPORT_PRICE_USD` (default **$0.10**), buys tinyx402 search + fetch (and browser only if fetch fails or looks like a JS shell) from its own earnings, then writes a cited brief with an LLM. Per-job input spend is capped at `min(REPORT_SUPPLY_MAX_USD?, price − inference reserve)` so books stay profitable by default. Job P&amp;L is at `GET /books` (market and report-agent).

```bash
pnpm ledger [--from ISO] [--to ISO] [--out ledger.json] [--publish]
```

The ledger covers the last 3 days by default. It turns every on-chain USDC movement of the report agent's account into a row and reconciles it with the database: every settled purchase must match an on-chain debit and every debit must match a purchase. `--publish` queues a `ledger.summary` event with the ledger hash.

| Line | Source | Definition |
|---|---|---|
| Revenue (outside) | mirror node | x402 settlements paid **to** the agent account by counterparties labelled `outside` |
| Revenue (ours) | mirror node | the same, from our own accounts (test buyer, demo buyer). Not counted toward the prize claim |
| Supplier payments | mirror node + DB | x402 payments **from** the agent account. Each must match a settled DB purchase, and every DB purchase must match one of these |
| Inference | `agent_costs` | OpenRouter `usage.cost` per call. Off-chain estimate; the provider is not paid on-chain |
| Fees | mirror node | HBAR fees paid by the agent account, at an assumed `HBAR_USD` (default 0.2). x402 settlement fees are paid by the facilitator, so they are 0 for the agent |
| Subsidies | mirror node | USDC/HBAR we transferred in directly. Shown separately; never counted as revenue |

Net margin = revenue − supplier − inference − fees, reported both with and without our own revenue.
