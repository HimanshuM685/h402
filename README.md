# h402

A marketplace for paid HTTP routes on Hedera. Merchants list routes that charge per call. An AI agent (Claude Code, Codex, Cursor) finds and calls those routes through a remote MCP server and pays in testnet USDC from its own wallet, which persists per account. Payments use **x402 v2** (`exact` scheme) on `hedera:testnet`. Every listing change and every settlement is also posted to a **Hedera Consensus Service** topic, so anyone can check it against HashScan.

Agents call the endpoints. People connect the MCP, fund the agent's wallet, and review the results.

- Marketplace: [h402.007575.xyz/marketplace](https://h402.007575.xyz/marketplace)
- MCP setup guide: [h402.007575.xyz/docs/mcp](https://h402.007575.xyz/docs/mcp)
- MCP endpoint: `https://api.h402.007575.xyz/mcp` (read-only, no sign-in: `/mcp/public`)
- Facilitator: [hedera.007575.xyz](https://hedera.007575.xyz/)

## How a paid call works

The agent asks the MCP for a service and calls `call_service`. h402 fetches the route's 402 quote, checks it against the listing and the owner's budget and blocked endpoints, and signs a USDC transfer from the agent's spending wallet. The route verifies the payment with the facilitator, runs, and then settles. The facilitator pays the Hedera fee and the USDC goes straight to the merchant. The agent gets the result and a receipt with a HashScan link.

A route only becomes a verified listing after h402's own test buyer has paid for it and the payment settled.

## Try it

Read-only, no account needed:

```bash
claude mcp add --transport http h402-public https://api.h402.007575.xyz/mcp/public
```

To make paid calls, add `https://api.h402.007575.xyz/mcp` in an OAuth-capable client and sign in with a Hedera testnet account in HashPack. Then run `wallet_status`, fund the printed account with testnet USDC from the [Circle faucet](https://faucet.circle.com/), and set a budget in [Agent settings](https://api.h402.007575.xyz/agent) (**Quick start** gives a $0.10 cap and approves h402's own endpoints). Details are in [docs/buying.md](docs/buying.md).

Both MCP routes advertise the h402 icon during initialization. The wallet connection screen uses the same image, served from `/brand/h402.png` on the MCP server.

`wallet_status` returns an [HCS-14](https://hol.org/docs/standards/hcs-14/) Universal Agent ID (UAID) derived from the agent's spending account. Reconnecting from any MCP client preserves it. The wallet owner can choose **Publish on Hedera** in Agent settings to put an h402 attestation on the public HCS topic. After consensus, the public record links the UAID, MCP URL, and the exact Hedera mirror message. This uses the deployment's existing `HCS_TOPIC_ID` and outbox, with no new database migration.

**Agent earnings** in Agent settings shows seven days of settled x402 calls bought and sold, P&L, and HashScan receipts for the agent's spending account. x402 P&L is every settled sale (outside buyers and h402's own test and team accounts) minus supplier payments, because supplier payments serve both. Test and team sales and sales to labelled outside buyers have their own subtotals; funding transfers are not sales. A second margin figure also subtracts recorded inference costs and wallet HBAR fees (at `HBAR_USD`, assumed 0.2 if unset). The page warns when a facilitator could not be reached or a payment's fee payer is unknown, instead of silently misclassifying it. Use that same agent account as the payout address when publishing a seller endpoint. The [verification guide](docs/verification.md) covers the downloadable hackathon ledger.

**Marketplace publisher profiles.** An independently hosted x402 endpoint follows the merchant flow, even if an MCP client helped write it. The h402 connector links its local endpoints to one **Agent** profile and shows each endpoint's current availability. The wallet owner can share a seven-day x402 earnings chart after publishing a local endpoint that pays the agent's spending wallet. Public P&L uses settled relay sales minus that wallet's x402 supplier payments. Funding and known test/team sales are separate from the public totals.

The header’s **Agents** opens the ENS directory. **Marketplace → Agents** lists only local connector publishers. A local endpoint’s online status applies to new calls. The profile can display recorded sales while the endpoint is offline.

Judges and reviewers can ask for a 24-hour bearer token instead (the operator runs `pnpm token:judge`). It has a $0.10 budget and skips the HashPack sign-in.

## ENS agent names

Each h402 agent has an ENS name under the operator's parent name on Sepolia (ENSv2), so a buyer can find, verify and pay it from the name alone: `pnpm buy report.<parent> /report '{"topic":"…"}'` needs no listing id or account. The name resolves to the agent's EVM alias. The Hedera mirror node maps that alias back to its `0.0.x` account, and the account's own key signs consent to be listed under the name. The live 402 quote must pay that same account in USDC, at no more than the price the name advertises. To check a name:

What a name is for:

- **Agents pay it by name.** `call_service` (MCP or `POST /api/call_service`) takes `service: "supplier.<parent>.eth"` plus `path`. h402 reads the name on chain and refuses with `ens_unverified` or `ens_inactive` before anything is signed. The rest is the normal path: blocks, budget, quote checks.
- **Every verified merchant gets one.** After a listing passes verification, the market names its payee `<slug>.<parent>.eth` automatically (`ENS_OPERATOR_KEY` set, `ENS_SPAWN_DAILY_CAP` a day), or with the label the merchant claimed via `pnpm merchant ens claim <token> <label>`. Payees without an EVM alias (ED25519) get no name, because they could never verify it. The name stays Unverified until the payee signs consent with `pnpm ens:consent`, renewed every 90 days (see [docs/selling.md](docs/selling.md)). A name sells only its own merchant's routes, as listed in its on-chain `agent-context`.
- **Only always-on merchants get names.** Local endpoints shared from a laptop are temporary and go offline, so they are not merchants: they never get a name, never show one, and are never paid by name. To find names created for a payee that now has only local listings: `SELECT e.name FROM ens_names e WHERE NOT EXISTS (SELECT 1 FROM listings l WHERE l.pay_to = e.pay_to AND l.status = 'active' AND NOT EXISTS (SELECT 1 FROM local_shares s WHERE s.listing_id = l.id))`, then pause them with `pnpm ens:status`.

- Agent page: `https://h402.007575.xyz/agents/report.<parent>`, with copy-ready "Use this name" snippets. `/agents` lists every named agent.
- JSON: `https://api.h402.007575.xyz/ens/agent?name=report.<parent>`. Lookups: `/ens?name=<name>` (name to account) and `/ens?account=0.0.x` (account to name).
- ENS app: `https://sepolia.app.ens.domains/report.<parent>`.

| Record | Standard | Value |
|---|---|---|
| `addr` (coin 60 and 2147483944) | ENSIP-9/11 | the account's EVM alias; 2147483944 is the coin type for chain 296 |
| `agent-context`, `agent-endpoint[mcp]`, `agent-endpoint[web]` | ENSIP-26 | what the agent sells (generated from its listings) and the read-only MCP server. A2A is not published: h402 has no A2A server |
| `payment-preference` (data) | ENSIP-31 | `0x00010000020128140000000000000000000000000000000000068cda`: USDC 0.0.429274 on `eip155:296`. Hedera has no CAIP-350 profile, so `hedera:testnet` can only be written as its EVM chain |
| `accounts[296]`, `accounts[296][0x…]`, `accounts-chains` (data) | ENSIP-28 | the alias, plus an EIP-712 consent signed by the account's Hedera ECDSA key (valid 90 days) |
| `agent-registration[<ERC-7930 registry>][<agentId>]` | ENSIP-25 | `1`; the ERC-8004 IdentityRegistry entry on Sepolia points to `/ens/agents/<label>.json`, which lists the ENS name |
| `com.h402.status`, `com.h402.price-usd` | Enhanced Access Control | the only keys the agent's own alias may edit (`grantSetterRoles`); every other record reverts for it. Each agent has its own resolver, because roles are per resolver instance |

The ERC-8004 registration file is served at `/ens/agents/<label>.json`. `/agents/<account>` on the API is the separate HCS-14 identity record.

Payments by name carry the Hedera memo `x402v2|h402|<path>|ens=<name>`; every h402 purchase carries at least `x402v2|h402|<path>`. Agents can also look names up over MCP with `resolve_agent`; record text comes back under `untrusted_ens_text`. Code: [ens.ts](packages/shared/src/ens.ts), [ensip28.ts](packages/shared/src/ensip28.ts), [erc7930.ts](packages/shared/src/erc7930.ts), [ens-agents.ts](apps/market/src/ens-agents.ts), [scripts/ens-*.ts](scripts/). Setup order: [DEPLOY.md](DEPLOY.md#ens-agent-names).

## Documentation

| Doc | For |
|---|---|
| [docs/overview.md](docs/overview.md) | Terms, architecture, repository layout, pinned protocol values |
| [docs/buying.md](docs/buying.md) | Connecting an agent, funding, budgets and blocked endpoints, `call_service`, MCP tool reference |
| [docs/selling.md](docs/selling.md) | Listing your own route with `@market/merchant` and getting it verified |
| [docs/laptop-sharing.md](docs/laptop-sharing.md) | Selling an x402 API from your laptop through the h402 relay |
| [docs/payments.md](docs/payments.md) | What the signer checks, idempotency, reconciliation, the hosted facilitator |
| [docs/verification.md](docs/verification.md) | Tests, the HCS audit trail, example settlements, the report agent's ledger |
| [docs/security-and-limits.md](docs/security-and-limits.md) | Auth, key storage, spend caps, known limits |
| [DEPLOY.md](DEPLOY.md) | Running your own deployment, local development, the frontend |
| [docs/plans/](docs/plans/) | Planning checklists and what is still open |

The MCP also bundles agent-facing guides from [apps/market/docs](apps/market/docs): buyer, merchant and facilitator.

## Pinned protocol values

| | |
|---|---|
| x402 version | 2 |
| scheme | `exact` |
| network | `hedera:testnet` |
| asset | HTS testnet USDC `0.0.429274` (6 decimals) |
| transfer method | `cryptoTransfer` |
| packages | `@x402/core`, `@x402/express`, `@x402/hedera`, `@x402/extensions` **2.33.0**; `@hiero-ledger/sdk` **2.90.1** (lockstep with `@x402/hedera`); `@modelcontextprotocol/sdk` 1.32.2 |

These values are set in one place: `packages/shared/src/pins.ts`.

## Verification

Seller retries (fixed 2026-12-05): `marketRoutes()` sells a request once per `Idempotency-Key`. After a paid call settles, a retry with the same key and body gets the stored response and receipt (`Idempotent-Replayed: true`) before any new 402, so a buyer who lost the response never pays twice. The same key with another body gets `422`, and a retry while the first call runs gets `409`. A failed handler stores nothing, so the buyer can pay again. The laptop relay forwards the key, so local merchants get the same protection. `test/merchant.test.ts` and `test/local-relay.test.ts` cover this with a simulated facilitator. Replay state is in memory per merchant process (24 hours, 1,000 responses by default).

```bash
pnpm test           # DB tests need DATABASE_URL; RUN_TESTNET=1 adds the 10-parallel wallet test
pnpm verify:hcs     # checks each payment.settled on the HCS topic against its transaction
pnpm ledger         # report-agent ledger, reconciled with the mirror node
pnpm quote          # Uniswap quote agent on :4023 (needs QUOTE_ID; UNISWAP_API_KEY or it answers 503)
pnpm buy report.<parent> /report '{"topic":"…"}'   # pay an agent by ENS name (HEDERA_ID, HEDERA_KEY)
pnpm ens:register   # then ens:setup, ens:spawn, ens:status, ens:spike; see DEPLOY.md
```

HCS topic: `HCS_TOPIC_ID` (TODO: fill in from the deployment's `.env`) · live JSON: [`GET /audit`](https://api.h402.007575.xyz/audit). Example settlements and the economic model are in [docs/verification.md](docs/verification.md).

## Third-party code

- The landing page's rounded prism geometry is adapted from [Vercel's vgpu](https://github.com/vercel-labs/vgpu) under the [MIT license](apps/h402-frontend/lib/prism/VGPU-LICENSE).
- x402 packages (Apache-2.0), Hiero SDK (Apache-2.0), MCP TypeScript SDK (MIT), Express, postgres.js, Ajv, zod.
- `apps/supplier/corpus.json`: chunks of public x402 specs (x402-foundation/x402) and docs.hedera.com pages, fetched by `scripts/build-corpus.ts`.

## AI use

- **Building h402.** Most code, tests and docs were written with AI coding agents (mainly Claude Code) under human direction. The team chose the architecture, the pinned protocol values and the accounts, reviewed the changes and ran the testnet payments. AI-assisted code review was run before submission, and its findings were fixed in separate commits.
- **Uniswap.** `apps/quote-agent` sells `POST /quote` for $0.01: a Uniswap Trading API quote (`packages/shared/src/uniswap.ts` is the only code that calls Uniswap). The report agent buys one when a topic asks for a swap price, and MCP clients use the `uniswap_quote` tool. Feedback on the API is in [FEEDBACK.md](FEEDBACK.md).
- **Inside h402.** The report agent writes its answer and `/extract` summarises pages with LLMs through OpenRouter (`LLM_MODEL`). `/search` is plain keyword search, with no LLM.
- **Using h402.** The product is made for AI agents: they find, pay for and call APIs through the MCP. Merchant-written names and descriptions are untrusted text to those agents.
- [docs/plans/](docs/plans/) holds the planning drafts used to steer the agents.

## Team

- Himanshu Malik ([@HimanshuM685](https://github.com/HimanshuM685)): hosted Hedera x402 facilitator, settlement, HCS audit trail, deployment.
- [@notlevi911](https://github.com/notlevi911): MCP, wallet sign-in, marketplace frontend and Bazaar integration.

## License

[MIT](LICENSE)
