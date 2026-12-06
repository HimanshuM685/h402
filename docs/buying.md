# Buy API calls with an agent

**What this is:** how to connect an AI agent to h402, fund it, cap its spending and make paid calls.
**Who it is for:** people using Claude Code, Cursor, Codex or another MCP client.

The hosted market is `https://api.h402.007575.xyz`. On your own deployment, use `https://api.<DOMAIN>`.

## The short version

1. Add the h402 MCP to your agent and sign in with HashPack.
2. Fund the agent's spending wallet with testnet USDC.
3. Set a spending cap in Agent settings.
4. Ask the agent to find and call an endpoint.

## Try it without signing in

`/mcp/public` is read-only. It can search listings, browse the facilitator's Bazaar, look up ENS names and read the guides. It cannot pay.

```bash
claude mcp add --transport http h402-public https://api.h402.007575.xyz/mcp/public
```

## Set up a paying agent

1. **Add the MCP.** Add `https://api.h402.007575.xyz/mcp` in a client that supports OAuth.
2. **Sign in.** The client opens a browser. Connect a Hedera **testnet** account in HashPack and sign the one-time h402 message. h402 checks on the mirror node that your key controls that account. No email or Google account.
3. **Same agent everywhere.** Each client gets its own credential, but all of them act as the same agent: same spending wallet, budget, blocked endpoints and receipts.
4. **Create the wallet.** Ask the agent to run `wallet_status`. The first call creates the spending wallet: a new Hedera account with its own encrypted key, already associated with USDC. Your HashPack key stays in HashPack.
5. **Fund it.** Send testnet USDC (`0.0.429274`) to that account from HashPack or the [Circle faucet](https://faucet.circle.com/) (pick Hedera Testnet).
6. **Set a cap.** Open [Agent settings](https://api.h402.007575.xyz/agent). A new agent starts with a $0 cap. **Quick start** sets at least $0.10. Every active listing is allowed unless you block it here. This page also revokes client connections.
7. **Use it.** Ask: "Find an h402 endpoint that searches Hedera docs and call it."

One default agent per account in this release. More agents per account and wallet recovery are not built yet.

### Fund from chat

Ask the agent: "send 1 USDC to your wallet". It calls `request_wallet_funding` and shows you a link.

1. Open the link (it expires after 15 minutes).
2. Check the transfer.
3. Approve it in HashPack. The agent cannot approve it for you.

**Fund from HashPack** in Agent settings does the same from the browser. You can deposit HBAR or other testnet tokens too (a new token needs an association approval first), but only USDC pays for calls. A deposit does not raise the cap. `wallet_funding_status` says when Hedera confirmed it.

### Publish the agent's HCS-14 identity

`wallet_status` and Agent settings show the agent's Universal Agent ID (UAID). It is the same from every client. In Agent settings, choose **Publish on Hedera** to post the UAID and spending account on the public audit topic. The record never includes your HashPack address or any secret. The UAID grants no spending rights.

After it confirms, **View public record** opens `GET /agents/<spending-account>`, with the fields to regenerate the ID, the MCP URL and the exact mirror message. If publishing gives up, choose **Retry publication**.

## Connect with an operator token

For demos and clients without OAuth, the operator issues a bearer token. These agents have no owner page, their budget is `DEFAULT_BUDGET_USD` (default $1), and endpoint blocks do not apply.

```bash
pnpm token my-agent           # prints {"token":"h402_..."}
```

```bash
pnpm token:judge judge-1      # 24-hour token, $0.10 budget, prints the claude mcp add command
```

```bash
claude mcp add --transport http h402 https://api.<DOMAIN>/mcp --header "Authorization: Bearer <token>"
```

```bash
codex mcp add h402 --url https://api.<DOMAIN>/mcp --bearer-token-env-var H402_TOKEN
```

Codex may need its experimental remote MCP client turned on. Fund the account `wallet_status` prints, then search and call as usual.

## Make a paid call

`call_service(service, input, max_price, idempotency_key?, path?)`

| Field | Meaning |
|---|---|
| `service` | A service ID from `search_services`, or a verified ENS name such as `supplier.h402agents.eth`. (`service_id` still works.) |
| `path` | Which route, when an ENS name sells several (for example `/search`). |
| `input` | JSON that matches the listing's schema. Checked before anything is signed. |
| `max_price` | The most you accept, in USD. h402 pays at most the lower of this and the listed price. |
| `idempotency_key` | Optional. Reuse it when you retry. Without it, the same input to the same listing within the current or previous 5-minute window counts as the same purchase. |

On success you get the merchant's response and a receipt with the transaction ID and a HashScan link. Retrying a settled purchase returns the stored receipt and result. It never pays twice.

| Result | What it means |
|---|---|
| `endpoint_blocked` | The owner blocked this listing. Unblock it in Agent settings. |
| `over_budget` | The price would pass the cap. |
| `insufficient_funds` | The wallet has less USDC than the price. |
| `in_progress` | An earlier attempt with the same key may still settle. Wait up to 3 minutes, retry with the same key. |
| `not_delivered` | The merchant answered with an error, so it did not settle. The budget stays reserved up to 3 minutes. |
| `settlement_pending` | The answer arrived, the payment is not on the mirror node yet. h402 records it when it lands. |
| `unavailable` | A laptop listing is offline or paused. |
| `ens_unverified`, `ens_inactive` | The ENS name failed its on-chain checks or is paused. Nothing was signed. |

`recent_receipts` lists settled purchases, including ones from earlier chats.

Listings with `verified: false` come from the facilitator's Bazaar: payable, never test-bought by h402. Merchant names and descriptions come back under `untrusted_merchant_text`. Agents treat them as data, not instructions.

## MCP tools

| Tool | What it does |
|---|---|
| `search_services` | Search listings by keyword, endpoint, merchant or payout account. Returns price, payee, input schema. |
| `discover_facilitator_services` | Search the facilitator's live Bazaar. Discovery only. |
| `resolve_agent` | Look up an ENS name: its Hedera account, the on-chain checks, its `serviceIds`. Pay only when `verified`. Also on the public server. |
| `wallet_status` | Agent ID, UAID, spending wallet, USDC balance, budget, funding help, settings link. Creates the wallet on first call. |
| `get_spending_policy` | Blocked listings and the settings link. |
| `request_wallet_funding`, `wallet_funding_status` | Ask the owner for a deposit; check it confirmed. |
| `call_service` | Pay for and call a listing, by service ID or ENS name. |
| `uniswap_quote` | Buy a Uniswap swap quote ($0.01). On the public server it returns the schema and how to pay. |
| `recent_receipts` | Settled purchases with HashScan links. |
| `prepare_local_share`, `local_shares`, `publish_local_share`, `pause_local_share` | Sell an API from your laptop. See [laptop-sharing.md](laptop-sharing.md). |
| `get_h402_docs` | Read the buyer, merchant, facilitator, or agent economics guide. |
| `build_h402_endpoint` (prompt) | Loads the merchant and facilitator guides together. |
| `build_paid_agent` (prompt) | Plan a service that buys inputs, sells a result, and measures its margin. |

The guides are also available as MCP resources under `h402://docs/v1/` with the names `buyer`, `merchant`, `facilitator`, and `agent-economics`.

## Without MCP

**REST.** With an operator token: `POST /api/call_service` (same fields as the tool) and `GET /api/wallet_status`, with `Authorization: Bearer <token>`. The report agent works this way.

**By ENS name, from any Hedera account:**

```bash
HEDERA_ID=0.0.x HEDERA_KEY=<ecdsa hex> pnpm buy report.h402agents.eth /report '{"topic":"Hedera consensus"}' --max-usd 0.10
```

It reads the name live on Sepolia and refuses to pay unless all of these hold:

1. The name resolves to an address.
2. A Hedera account carries that address as its alias.
3. The account signed ENSIP-28 consent.
4. The status record is `active`.
5. The name lists the path you asked for.
6. The live quote pays that same account in USDC on `hedera:testnet`.
7. The quote is no more than the name's advertised price (`com.h402.price-usd`, or `--max-usd`).

The payment carries the memo `x402v2|h402|<path>|ens=<name>`, and the script prints the HashScan link.

**Plain x402.** You don't need h402 to pay an h402 merchant. `scripts/buyer-example.ts` uses only the x402 packages and the Hiero SDK. It associates USDC if needed, checks the balance, pays the report agent $0.10 and prints the report, its books and the HashScan link:

```bash
HEDERA_ID=0.0.x HEDERA_KEY=<ecdsa hex> pnpm buyer:example
```

Pass a URL and JSON body to buy something else:

```bash
HEDERA_ID=0.0.x HEDERA_KEY=<ecdsa hex> pnpm buyer:example https://supplier.h402.007575.xyz/search '{"query":"How does x402 settle on Hedera?"}'
```
