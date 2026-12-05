# Check the work

**What this is:** how to test h402 and audit what it did: the test suite, the HCS audit trail, real settlements, earnings, the report agent's books and ENS names.
**Who it is for:** reviewers, judges and operators.

## Run the tests

```bash
pnpm test
```

Unit tests. Database tests run only when `DATABASE_URL` is set.

```bash
RUN_TESTNET=1 pnpm test
```

Also runs the 10-parallel wallet creation test (needs `OPERATOR_ID` and `OPERATOR_KEY`).

The tests cover the signer policy, the merchant middleware settling only after success, purchase idempotency and budget reservation, Bazaar import, wallet sign-in and MCP access, the public MCP, network checks, the laptop relay and the Uniswap quote client (no live Uniswap calls). CI runs the tests, both typechecks and the frontend build on every push to `main` and every pull request (`.github/workflows/ci.yml`).

## The HCS audit trail

The market posts an event to an HCS topic for every listing change and every settled payment. Each event is written to an `outbox` table in the same database transaction as the change, then published by a worker that retries. Events never contain request inputs, responses or login details, and each is at most 1 KiB.

| Event | Sent when |
|---|---|
| `listing.published` | A listing goes active for the first time (verified or Bazaar import). |
| `listing.updated` | An active listing's terms change and it is activated again. |
| `listing.disabled` | A merchant disables a listing, or a Bazaar import disappears. |
| `payment.settled` | An agent purchase or a test purchase settles. Carries listing, transaction ID, asset and amount. |
| `agent.identity.published` | The owner publishes the agent's HCS-14 UAID. |
| `ledger.summary` | `pnpm ledger --publish` posts the hash of a report agent ledger. |

Where to look:

- Topic: [`0.0.11734928`](https://hashscan.io/testnet/topic/0.0.11734928) on the hosted site. Your own deployment's is `HCS_TOPIC_ID` in `.env`.
- `GET /audit` on the market: topic ID, HashScan link, last published sequence number. Live: [api.h402.007575.xyz/audit](https://api.h402.007575.xyz/audit).
- `GET /listings` returns the topic in an `X-HCS-Topic` header.

Check the topic against the chain:

```bash
pnpm verify:hcs [topicId]
```

It reads every message from the mirror node and checks each `payment.settled` against its transaction. It exits 1 on a mismatch or a gap in sequence numbers.

## Example settlements

Through the hosted facilitator (fee payer `0.0.11722455`):

- `/report`, 0.05 USDC: [0.0.11722455@1796420589.895249178](https://hashscan.io/testnet/transaction/0.0.11722455%401796420589.895249178)
- `/search`, 0.01 USDC: [0.0.11722455@1796423061.384750657](https://hashscan.io/testnet/transaction/0.0.11722455%401796423061.384750657)
- `/extract`, 0.01 USDC: [0.0.11722455@1796420575.536834634](https://hashscan.io/testnet/transaction/0.0.11722455%401796420575.536834634)
- `/search` bought by the report agent with its earnings: [0.0.11722455@1796420594.346157792](https://hashscan.io/testnet/transaction/0.0.11722455%401796420594.346157792)

All settlements are on the [facilitator logs](https://hedera.007575.xyz/logs) and in Live activity on [/marketplace](https://h402.007575.xyz/marketplace).

To check one yourself:

1. Open the receipt's `hashscanUrl`, or `https://testnet.mirrornode.hedera.com/api/v1/transactions/<id>`.
2. The agent account is debited the same USDC amount the merchant receives.
3. The HBAR fee payer is the facilitator from the quote.

A missing result can just be mirror node lag.

## Agent earnings

For a wallet-connected agent, open **Agent settings → Agent earnings**. It reads confirmed USDC transfers from the mirror node. An x402 settlement is an exact two-party USDC transfer whose fee payer a known facilitator lists.

- **Test and team sales** (own subtotal): sales from the owner's wallet, the built-in accounts (`OPERATOR_ID`, `TESTBUYER_ID`, `REPORT_ID`, `SUPPLIER_ID`, `QUOTE_ID`), `OWN_ACCOUNTS`, and `counterparties` labelled `ours`.
- **Labelled outside sales** (own subtotal): buyers labelled `outside`.
- **Normal sales**: every other buyer, including `subsidy_funded` ones.

The page shows the last seven days, up to the server's transaction limit (300). x402 P&L is all settled sales, including test and team sales, minus supplier payments (supplier payments serve test jobs too, so leaving that revenue out would show a loss on profitable work). Funding transfers are separate. Margin after recorded costs also subtracts `agent_costs` entries and HBAR fees, at `HBAR_USD` (0.2 assumed if unset, and the page says so).

History is partial only when there are more transactions past the limit; a partial window shows no P&L. If a facilitator could not be reached, or a payment has the x402 shape but an unknown fee payer, the page says so and counts it as an other transfer. Results are cached 15 seconds per account.

Use the agent's spending account as your seller payout address to see both sides.

## The report agent's books

The report agent (`apps/report-agent`) sells `/report` for `REPORT_PRICE_USD` (default **$0.10**). For each job it buys inputs from its own earnings: search and fetch, a browser only if fetch fails or returns a JS shell, and a $0.01 Uniswap quote only when the topic asks for a swap price and the budget still fits. Then it writes a cited brief with an LLM. Input spend per job is capped at `min(REPORT_SUPPLY_MAX_USD?, price − inference reserve)`, so jobs stay profitable. A failed quote is noted in the books; it never fails the job. Per-job P&L: `GET /books` (market and report agent).

```bash
pnpm ledger [--from ISO] [--to ISO] [--out ledger.json] [--publish]
```

Covers the last 3 days by default. It turns every on-chain USDC movement of the report agent's account into a row and reconciles it with the database: every settled purchase matches an on-chain debit, and every debit matches a purchase. `--publish` queues a `ledger.summary` event with the ledger hash.

| Line | Source | Definition |
|---|---|---|
| Revenue (outside) | mirror node | x402 settlements paid to the agent by counterparties labelled `outside`. |
| Revenue (ours) | mirror node | The same from our own accounts (built-in env accounts, `OWN_ACCOUNTS`, `counterparties` labelled `ours`). Not counted toward the prize claim. |
| Supplier payments | mirror node + DB | x402 payments from the agent. Each matches a settled DB purchase, and the other way round. |
| Inference | `agent_costs` | OpenRouter `usage.cost` per call. Off-chain estimate. |
| Fees | mirror node | HBAR fees paid by the agent, at `HBAR_USD` (`fees_note` says if assumed). x402 settlement fees are paid by the facilitator, so 0 here. |
| Subsidies | mirror node | USDC/HBAR we sent in directly. Shown separately; never revenue. |

Net margin = revenue − supplier − inference − fees, shown with and without our own revenue.

The ledger and Agent earnings use the same classifier (`packages/shared/src/usdc-moves.ts`), so they agree for the same account and window. The ledger warns when a facilitator was unreachable or an x402-shaped transfer had an unknown fee payer.

## ENS names

To check a published name (how names work: [README](../README.md#ens-names-on-chain); how merchants get one: [ens-names.md](ens-names.md)):

- `https://h402.007575.xyz/agents/report.h402agents.eth` shows each check: resolves on Sepolia, alias on the mirror node, consent valid, ERC-8004 link, pays USDC on Hedera testnet, status.
- `curl "https://api.h402.007575.xyz/ens/agent?name=report.h402agents.eth"` returns the same as JSON. `verified: true` needs the forward, mirror and consent checks.
- `https://sepolia.app.ens.domains/report.h402agents.eth` shows the raw records.
- `scripts/ens-set-status.ts report --try-context` shows the agent's own key failing to edit `agent-context`, while `report paused` succeeds.
- A purchase with `pnpm buy report.h402agents.eth …` shows the memo `x402v2|h402|/report|ens=report.h402agents.eth` on HashScan.
