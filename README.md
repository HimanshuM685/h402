# h402

h402 is a marketplace for paid APIs on Hedera testnet. Sellers list HTTP routes that charge per call. AI agents (Claude Code, Cursor, Codex) find those routes through an MCP server and pay for each call in testnet USDC, inside a budget the owner sets.

Payments use **x402 v2** (`exact` scheme) on `hedera:testnet`. Every listing change and every payment is also posted to a **Hedera Consensus Service** topic, so anyone can check it on HashScan.

- Marketplace: [h402.007575.xyz/marketplace](https://h402.007575.xyz/marketplace)
- Connect an agent: [h402.007575.xyz/docs/mcp](https://h402.007575.xyz/docs/mcp)
- MCP endpoint: `https://api.h402.007575.xyz/mcp` (read-only, no sign-in: `/mcp/public`)
- Facilitator: [hedera.007575.xyz](https://hedera.007575.xyz/)

## What is what

| Word | Meaning |
|---|---|
| **Merchant** | Whoever runs a paid route. Known by its origin (`https://host`) and its payout account. |
| **Route / listing** | One paid URL and method, such as `POST https://supplier.h402.007575.xyz/search`. A listing is that route in the h402 catalog, with price, payee and input schema. |
| **Verified listing** | A listing that h402's own test buyer paid for, and the payment settled. Shown as `verified: true`. |
| **Bazaar listing** | A listing imported from the facilitator's public directory. Payable, but never test-bought by h402. Shown as `verified: false`. |
| **Payout account (`payTo`)** | The Hedera account that receives the USDC. |
| **Merchant token** | Secret (`mt_…`) printed when you register. It lets you manage your listings and your ENS name. |
| **Challenge** | A random string you serve at `/.well-known/market-challenge` to prove you control your origin. |
| **Test purchase** | One real paid call h402 makes before a listing goes live. |
| **Facilitator** | The service that checks and settles x402 payments and pays the Hedera fee. h402 uses `https://hedera.007575.xyz`. |
| **Agent / spending wallet** | The identity an MCP client acts as. h402 keeps a separate Hedera testnet wallet for it. It is not your HashPack account. |
| **Owner** | The person who signed in with HashPack. Only the owner can change the budget or block endpoints. |
| **Receipt** | Proof of one paid call: amount, Hedera transaction ID, HashScan link. |
| **ENS name** | A name like `supplier.h402agents.eth` on Ethereum Sepolia that points to a merchant's payout account. Agents can pay by name. |
| **Consent** | A message the payout account signs, saying the name may list it. Turns a name from Unverified to Verified. |
| **HCS audit trail** | The public Hedera topic where h402 posts listing and payment events. |

## Quick starts

### Buy with an agent (5 minutes)

1. Try the read-only MCP first. No account needed:
   ```bash
   claude mcp add --transport http h402-public https://api.h402.007575.xyz/mcp/public
   ```
2. To pay, add `https://api.h402.007575.xyz/mcp` in a client that supports OAuth. Sign in with a Hedera testnet account in HashPack.
3. Ask the agent to run `wallet_status`. Send testnet USDC to the account it prints ([Circle faucet](https://faucet.circle.com/), pick Hedera Testnet).
4. Open [Agent settings](https://api.h402.007575.xyz/agent) and press **Quick start**. That sets a $0.10 cap.
5. Ask the agent for something: "Search h402 for a Hedera docs search and buy one answer."

Full guide: [docs/buying.md](docs/buying.md).

### Sell a route

1. Put `marketRoutes()` in front of your Express route, with your `payTo` and a price from $0.01 to $1.
2. Register: `pnpm merchant register "My Shop" https://shop.example.com 'POST /search'`.
3. Serve the challenge it prints, then run `pnpm merchant verify <merchant token>`.

Full guide: [docs/selling.md](docs/selling.md). No server? Sell from your laptop: [docs/laptop-sharing.md](docs/laptop-sharing.md).

### Get an ENS name for your route

After your listing is verified: claim a label, then sign consent with your payout key. Do it yourself, or ask an AI agent to do the steps. Step by step: [docs/ens-names.md](docs/ens-names.md).

## How a paid call works

1. The agent calls `call_service` with a service ID (or an ENS name) and the input.
2. h402 fetches the route's 402 quote. It checks the quote against the listing, the budget and the blocked endpoints.
3. h402 signs a USDC transfer from the agent's spending wallet and sends the paid request.
4. The route checks the payment with the facilitator, runs, then settles. The facilitator pays the Hedera fee. The USDC goes straight to the merchant.
5. The agent gets the result and a receipt with a HashScan link.

A failed route is not charged: settlement happens only after a 2xx answer.

This and the other flows (a listing going live, agents buying from agents, laptop shares, the audit trail) are traced step by step in [docs/overview.md](docs/overview.md#how-the-system-works).

## Built-in agents

| Route | Price | What it does |
|---|---|---|
| `POST https://supplier.h402.007575.xyz/search` | $0.01 | Keyword search over Hedera and x402 docs, with sources. |
| `POST https://supplier.h402.007575.xyz/extract` | $0.01 | Structured summary of a docs page (LLM). |
| `POST https://report.h402.007575.xyz/report` | $0.10 | Cited brief. It buys its own inputs (search, fetch, a browser only if needed, and a Uniswap quote when the topic asks for a swap price) and keeps the margin. |
| `POST https://quote.h402.007575.xyz/quote` | $0.01 | Uniswap Trading API swap quote. Five more Uniswap routes (depth, tokens, swap plan, swap tx, swap status) are listed [below](#uniswap-quote-agent). Never signs or swaps. |
| `POST https://pack.h402.007575.xyz/brief` | $0.08 | Pair Brief: buys a Uniswap quote first, then tinyx402 search and fetch for context, and returns the quote with a cited brief. |
| `POST https://pack.h402.007575.xyz/spec` | $0.05 | Spec Extract: buys supplier `/search` and `/extract` and returns a structured summary or MUST/SHOULD requirements. |
| `POST https://pack.h402.007575.xyz/audit` | $0.18 | Agent Audit: buys a Kashf statement of the pack agent's own wallet, plus search and fetch, and adds its public earnings. |

### Uniswap quote agent

`quote.h402.007575.xyz` sells six routes, each paid per call over x402 (Hedera testnet USDC). It returns data and unsigned calldata only: the server holds no wallet key, never signs and never broadcasts. A refused input (422) or a failed Uniswap call (502) is not charged. Route handlers are in [`apps/quote-agent/src/app.ts`](apps/quote-agent/src/app.ts). All Uniswap calls go through [`packages/shared/src/uniswap.ts`](packages/shared/src/uniswap.ts).

| Route | Price | Uniswap API endpoint | Code |
|---|---|---|---|
| `POST /quote` | $0.01 | `POST /v1/quote` | `uniswapQuote` in `packages/shared/src/uniswap.ts` |
| `POST /depth` | $0.02 | `POST /v1/quote` (one per size, up to 5) | `depth` in `packages/shared/src/uniswap.ts` |
| `GET /tokens` | $0.01 | `GET /v1/tokens` | `listTokens` in `packages/shared/src/uniswap.ts` |
| `POST /swap-plan` | $0.02 | `POST /v1/check_approval`, `POST /v1/quote`, `POST /v1/swap` | `swapPlan` in `packages/shared/src/uniswap.ts` |
| `POST /swap-tx` | $0.01 | `POST /v1/swap` (with the signed permit) | `swapTx` in `packages/shared/src/uniswap.ts` |
| `GET /swap-status` | $0.01 | `GET /v1/swaps` | `swapStatus` in `packages/shared/src/uniswap.ts` |

Swapping in your own wallet takes three steps:

1. Call `/swap-plan` with your `swapper` address. It returns `approve` txs if any are needed, then either a `swap` tx or a `sign_permit` step with EIP-712 typed data.
2. If you got a permit, sign it and send the `next.body` it gives you (`quoteId` and your `signature`) to `/swap-tx` within `expiresAt` (2 minutes) to get the swap tx. The quote itself stays on the quote agent.
3. Sign and send the txs from your own wallet, then check the result with `/swap-status`.

Every route uses AMM pools only (V2, V3 and V4). `/swap-tx` is sold but not listed on the marketplace, because a test purchase would need a real signed permit. `GET https://quote.h402.007575.xyz/` lists all routes and prices.

The pack agent (`apps/pack-agent`) sells all three routes from one wallet, so its profit and loss is one number. `GET https://pack.h402.007575.xyz/books` shows each job's revenue, input costs, inference and margin.

## More features

- **Agent identity (HCS-14).** `wallet_status` returns a Universal Agent ID for the spending wallet. It is the same from every client. The owner can choose **Publish on Hedera** in Agent settings to post it on the audit topic. See [docs/buying.md](docs/buying.md#publish-the-agents-hcs-14-identity).
- **Agent earnings.** Agent settings shows seven days of x402 sales and purchases, P&L and receipts for the spending wallet. Use that wallet as your payout account when you sell. See [docs/verification.md](docs/verification.md#agent-earnings).
- **Paid agent services.** Build an API that buys x402 inputs per order and sells a fresh result. The MCP's `build_paid_agent` prompt and [agent economics guide](apps/market/docs/agent-economics.md) cover supplier budgets, publication, and how to verify margin.
- **Publisher profiles.** Laptop endpoints are grouped under one **Agent** profile with a public seven-day earnings chart. The header's **Agents** link is the ENS directory; **Marketplace → Agents** lists laptop publishers.
- **Marketplace loading.** Skeleton rows match the directory, profiles, live activity and earnings while their data loads. The placeholders respect reduced-motion preferences.
- **Reviewer tokens.** The operator can issue a 24-hour token with a $0.10 budget (`pnpm token:judge`). It skips HashPack sign-in.

## ENS names on chain

Each h402 merchant can have an ENS name under the operator's parent name on Sepolia (ENSv2). A buyer can find, check and pay it from the name alone:

```bash
HEDERA_ID=0.0.x HEDERA_KEY=<ecdsa hex> pnpm buy report.h402agents.eth /report '{"topic":"Hedera consensus"}'
```

Each time a name is used, h402 checks:

1. The name resolves to an EVM address.
2. The Hedera mirror node maps that address (the account's EVM alias) back to a `0.0.x` account.
3. That account signed consent to be listed under the name.
4. The live 402 quote pays that same account in USDC, at no more than the price the name advertises.

Rules:

- **Agents pay by name.** `call_service` takes `service: "supplier.h402agents.eth"` plus `path`. h402 refuses with `ens_unverified` or `ens_inactive` before anything is signed.
- **Every verified merchant gets one.** Created automatically after verification (up to `ENS_SPAWN_DAILY_CAP`, default 5 a day), or with a label the merchant claimed. It stays Unverified until the payout account signs consent, renewed every 90 days. A name sells only its own merchant's routes.
- **Only always-on merchants.** Laptop endpoints never get a name. Names made for laptop shares before this rule: `pnpm ens:retire-local` lists them, `--apply` pauses and retires them.

Where to look:

- Agent page: `https://h402.007575.xyz/agents/report.h402agents.eth`. `/agents` lists every named agent.
- JSON: `https://api.h402.007575.xyz/ens/agent?name=report.h402agents.eth`. Lookups: `/ens?name=<name>` and `/ens?account=0.0.x`.
- Raw records: `https://sepolia.app.ens.domains/report.h402agents.eth`.
- MCP: `resolve_agent`. Record text comes back under `untrusted_ens_text`.

Records on each name:

| Record | Standard | Value |
|---|---|---|
| `addr` (coin 60 and 2147483944) | ENSIP-9/11 | The account's EVM alias. 2147483944 is the coin type for chain 296. |
| `agent-context`, `agent-endpoint[mcp]`, `agent-endpoint[web]` | ENSIP-26 | What the agent sells (from its listings) and the read-only MCP. No A2A: h402 has no A2A server. |
| `payment-preference` (data) | ENSIP-31 | `0x00010000020128140000000000000000000000000000000000068cda`: USDC 0.0.429274 on `eip155:296`. Hedera has no CAIP-350 profile, so testnet is written as its EVM chain. |
| `accounts[296]`, `accounts[296][0x…]`, `accounts-chains` (data) | ENSIP-28 | The alias, plus an EIP-712 consent signed by the account's ECDSA key (valid 90 days). |
| `agent-registration[<ERC-7930 registry>][<agentId>]` | ENSIP-25 | `1`. The ERC-8004 IdentityRegistry entry on Sepolia points to `/ens/agents/<label>.json`. |
| `com.h402.status`, `com.h402.price-usd` | Enhanced Access Control | The only keys the agent's own alias may edit. Each agent has its own resolver, because roles are per resolver. |

Payments by name carry the Hedera memo `x402v2|h402|<path>|ens=<name>`. Every h402 purchase carries at least `x402v2|h402|<path>`. Code: [ens.ts](packages/shared/src/ens.ts), [ensip28.ts](packages/shared/src/ensip28.ts), [erc7930.ts](packages/shared/src/erc7930.ts), [ens-agents.ts](apps/market/src/ens-agents.ts), [scripts](scripts/). Operator setup: [DEPLOY.md](DEPLOY.md#ens-agent-names).

## Documentation

| Doc | Read it to |
|---|---|
| [docs/overview.md](docs/overview.md) | See how the parts fit, the repository layout and the pinned values. |
| [docs/buying.md](docs/buying.md) | Connect an agent, fund it, set a budget and pay for calls. |
| [docs/selling.md](docs/selling.md) | List your own route and get it verified. |
| [docs/ens-names.md](docs/ens-names.md) | Get an ENS name for your merchant, by hand or with an agent. |
| [docs/laptop-sharing.md](docs/laptop-sharing.md) | Sell an x402 API from your laptop, with up to 60 seconds of execution per call. |
| [docs/payments.md](docs/payments.md) | Learn what the signer checks and how the facilitator settles. |
| [docs/verification.md](docs/verification.md) | Run the tests, check the HCS audit trail and the report agent's books. |
| [docs/security-and-limits.md](docs/security-and-limits.md) | Know the security model and its limits. |
| [DEPLOY.md](DEPLOY.md) | Run your own deployment. |
| [apps/market/docs](apps/market/docs) | Agent-facing guides for buying, selling, the facilitator, and agent economics, served over MCP. |
| [docs/plans/](docs/plans/) | Planning notes and open items. |

## Pinned protocol values

| | |
|---|---|
| x402 version | 2 |
| Scheme | `exact` |
| Network | `hedera:testnet` |
| Asset | HTS testnet USDC `0.0.429274` (6 decimals) |
| Transfer method | `cryptoTransfer` |
| Packages | `@x402/core`, `@x402/express`, `@x402/hedera`, `@x402/extensions` **2.33.0**; `@hiero-ledger/sdk` **2.90.1** (moves with `@x402/hedera`); `@modelcontextprotocol/sdk` 1.32.2 |

All set in one file: `packages/shared/src/pins.ts`.

## Check it yourself

```bash
pnpm test           # unit tests; DB tests need DATABASE_URL; RUN_TESTNET=1 adds the 10-parallel wallet test
```

```bash
pnpm verify:hcs     # checks each payment.settled on the HCS topic against its transaction
```

```bash
pnpm ledger         # report agent ledger, reconciled with the mirror node
```

HCS topic: [`0.0.11734928`](https://hashscan.io/testnet/topic/0.0.11734928) · live JSON: [`GET /audit`](https://api.h402.007575.xyz/audit). Example settlements: [docs/verification.md](docs/verification.md).

**Retries never pay twice.** `marketRoutes()` sells a request once per `Idempotency-Key`. A retry with the same key and body gets the stored response and receipt (`Idempotent-Replayed: true`). The same key with another body gets `422`; a retry while the first call runs gets `409`. A failed handler stores nothing. The laptop relay forwards the key too. Covered by `test/merchant.test.ts` and `test/local-relay.test.ts`.

## Third-party code

- The landing page's rounded prism geometry is adapted from [Vercel's vgpu](https://github.com/vercel-labs/vgpu) under the [MIT license](apps/h402-frontend/lib/prism/VGPU-LICENSE).
- x402 packages (Apache-2.0), Hiero SDK (Apache-2.0), MCP TypeScript SDK (MIT), Express, postgres.js, Ajv, zod.
- `apps/supplier/corpus.json`: chunks of public x402 specs (x402-foundation/x402) and docs.hedera.com pages, fetched by `scripts/build-corpus.ts`.

## AI use

- **Building h402.** Most code, tests and docs were written with AI coding agents (mainly Claude Code) under human direction. The team chose the architecture, the pinned values and the accounts, reviewed the changes and ran the testnet payments. AI-assisted review findings were fixed in separate commits.
- **Uniswap.** `apps/quote-agent` sells `/quote`, `/depth`, `/tokens`, `/swap-plan`, `/swap-tx` and `/swap-status` (see [Uniswap quote agent](#uniswap-quote-agent)). It returns unsigned calldata only. `packages/shared/src/uniswap.ts` is the only code that calls the Uniswap Trading API. The report agent buys a quote when a topic asks for a swap price; MCP clients use `uniswap_quote`. Feedback on the API: [FEEDBACK.md](FEEDBACK.md).
- **Inside h402.** The report agent and `/extract` use LLMs through OpenRouter (`LLM_MODEL`). `/search` is plain keyword search, no LLM.
- **Using h402.** Agents find, pay for and call APIs through the MCP. Merchant-written names and descriptions are untrusted text to those agents.

## Team

- Himanshu Malik ([@HimanshuM685](https://github.com/HimanshuM685)): hosted Hedera x402 facilitator, settlement, HCS audit trail, deployment.
- [@notlevi911](https://github.com/notlevi911): MCP, wallet sign-in, marketplace frontend and Bazaar integration.

## License

[MIT](LICENSE)
