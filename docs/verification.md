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

- Topic ID: [`0.0.11734928`](https://hashscan.io/testnet/topic/0.0.11734928) for the hosted deployment. Your own deployment's is `HCS_TOPIC_ID` in `.env` (written by bootstrap).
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

For a wallet-connected agent, open **Agent settings → Agent earnings**. It reads confirmed USDC transfers from the mirror node. An x402 settlement is an exact two-party USDC transfer whose fee payer is listed by a known facilitator. Sales from the owner's wallet, the built-in accounts (`OPERATOR_ID`, `TESTBUYER_ID`, `REPORT_ID`, `SUPPLIER_ID`), `OWN_ACCOUNTS` and `counterparties` labelled `ours` are test and team sales and have their own subtotal. So do sales from buyers labelled `outside`. Every other buyer, including `subsidy_funded` ones, is a normal sale. Use the agent's spending account as the seller payout address to see both sides of the activity.

The dashboard shows the last seven days, up to the transaction limit the server reports (300). It counts settled x402 calls sold, test and team calls sold, and calls bought. x402 P&L is all settled sales, including test and team sales, minus supplier payments. Supplier payments serve test jobs too, so leaving that revenue out would show a loss on profitable work. Funding transfers are separate. Margin after recorded costs also subtracts entries in `agent_costs` and the HBAR fees the wallet paid, converted at `HBAR_USD`. If that is unset, the page uses 0.2 and says it is an assumption.

History is partial only when there are more transactions after the limit. A partial window shows no P&L or margin. If a facilitator could not be reached, or a payment has the x402 shape but a fee payer no facilitator lists (for example, after a fee payer rotation), the page says so in a note and counts the payment as an other transfer. Results are cached for 15 seconds per account.

The report agent (`apps/report-agent`) is a package agent: it sells `/report` for `REPORT_PRICE_USD` (default **$0.10**), buys tinyx402 search + fetch (and browser only if fetch fails or looks like a JS shell) from its own earnings, then writes a cited brief with an LLM. Per-job input spend is capped at `min(REPORT_SUPPLY_MAX_USD?, price − inference reserve)` so books stay profitable by default. Job P&amp;L is at `GET /books` (market and report-agent).

```bash
pnpm ledger [--from ISO] [--to ISO] [--out ledger.json] [--publish]
```

The ledger covers the last 3 days by default. It turns every on-chain USDC movement of the report agent's account into a row and reconciles it with the database: every settled purchase must match an on-chain debit and every debit must match a purchase. `--publish` queues a `ledger.summary` event with the ledger hash.

| Line | Source | Definition |
|---|---|---|
| Revenue (outside) | mirror node | x402 settlements paid **to** the agent account by counterparties labelled `outside`. A settlement is an exact two-party USDC transfer whose fee payer a known facilitator lists |
| Revenue (ours) | mirror node | the same, from our own accounts: the built-in env accounts, `OWN_ACCOUNTS`, and `counterparties` labelled `ours`. Not counted toward the prize claim |
| Supplier payments | mirror node + DB | x402 payments **from** the agent account. Each must match a settled DB purchase, and every DB purchase must match one of these |
| Inference | `agent_costs` | OpenRouter `usage.cost` per call. Off-chain estimate; the provider is not paid on-chain |
| Fees | mirror node | HBAR fees paid by the agent account, at `HBAR_USD` (assumed 0.2 if unset; `fees_note` says which). x402 settlement fees are paid by the facilitator, so they are 0 for the agent |
| Subsidies | mirror node | USDC/HBAR we transferred in directly. Shown separately; never counted as revenue |

Net margin = revenue − supplier − inference − fees, reported both with and without our own revenue.

The ledger and the Agent earnings page classify transfers with the same code (`packages/shared/src/usdc-moves.ts`), so they agree for the same account and window. The ledger prints a warning when a facilitator was unreachable, or when x402-shaped transfers had an unknown fee payer and were left out of revenue and supplier payments.

## ENS agent names

To check a published name (see the README's "ENS agent names" section):

- `https://h402.007575.xyz/agents/report.<parent>` shows each check: resolves on Sepolia, alias found on the mirror node, consent valid, ERC-8004 link, pays in USDC on Hedera testnet, status.
- `curl https://api.h402.007575.xyz/ens/agent?name=report.<parent>` returns the same as JSON. `verified: true` needs the forward, mirror and consent checks.
- `https://sepolia.app.ens.domains/report.<parent>` shows the raw records.
- `scripts/ens-set-status.ts report --try-context` shows the agent's own key failing to edit `agent-context`, while `report paused` succeeds.
- A purchase made with `pnpm buy report.<parent> …` shows the memo `x402v2|h402|/report|ens=report.<parent>` on HashScan.
