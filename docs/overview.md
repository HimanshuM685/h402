# How h402 fits together

**What this is:** the map. What each part does, where it runs, how a request moves through the system, and the fixed protocol values.
**Who it is for:** anyone new to the code. For terms, see the [glossary in the README](../README.md#what-is-what).

## In one paragraph

Merchants run paid HTTPS routes. The **market** keeps a catalog of them and test-buys each one before it goes live. AI agents connect to the market's **MCP server**, find a route and pay for each call in testnet USDC from a **spending wallet** the market keeps for them. The **facilitator** checks and settles each payment on Hedera. The market posts every listing change and payment to an **HCS topic**, so anyone can audit it. Some of the built-in merchants are agents themselves: they buy their inputs through the same market and keep the margin.

## The parts

```
 Claude Code / Cursor / Codex                      laptop connector (~/.h402)
        │ MCP over HTTP (OAuth or bearer)                 │ long-poll
        ▼                                                 ▼
 ┌─ market  api.DOMAIN  (apps/market) ──────────────────────────────────────────┐
 │  mcp.ts, oauth.ts        /mcp, /mcp/public, wallet sign-in (HashPack)        │
 │  catalog.ts              merchants, listings, challenge, test purchase       │
 │  signer.ts, policy.ts    spending wallets, budget, blocks, signed-bytes check│
 │  funding.ts              owner-approved deposits                              │
 │  local-relay.ts,         laptop shares: pairing, relay queue, health          │
 │    local-shares.ts                                                            │
 │  discovery.ts            Bazaar import (verified: false listings)             │
 │  hcs.ts                  outbox → HCS topic                                   │
 │  identity.ts             HCS-14 agent IDs                                     │
 │  earnings.ts,            wallet P&L (mirror node), public earnings            │
 │    public-earnings.ts      (facilitator settlement log)                       │
 │  ens-agents.ts           ENS names for always-on payees                       │
 └───────┬───────────────────────────┬───────────────────────────┬──────────────┘
         │ signed USDC transfer      │ SQL                       │ events
         ▼                           ▼                           ▼
 merchant routes               Neon Postgres                HCS topic ─► mirror node
   supplier.DOMAIN   /search, /extract
   report.DOMAIN     /report          ─┐ buy inputs through the market
   pack.DOMAIN       /brief /spec /audit ┘ (call_service with their own token)
   quote.DOMAIN      /quote /depth /tokens /swap-plan /swap-tx /swap-status ─► Uniswap Trading API
   outside merchants, tinyx402 (search/fetch/browser), Kashf (wallet statements)
         │ /verify, /settle
         ▼
 facilitator  hedera.007575.xyz  ── submits the transfer to Hedera and pays the fee

 web  DOMAIN  (apps/h402-frontend): reads GET /listings and the hosted Bazaar
 Sepolia ENSv2: agent names and records, read live by the market
```

## What runs where

Each service is one container in `docker-compose.yml`, behind Nginx on its own host name.

| Container | Host | Sells | Secrets it gets |
|---|---|---|---|
| `market` | `api.DOMAIN` | nothing; it runs the catalog, MCP and signer | the whole `.env`: `OPERATOR_KEY`, `MASTER_KEY`, the test buyer key |
| `supplier` | `supplier.DOMAIN` | `POST /search` $0.01, `POST /extract` $0.01 | `OPENROUTER_API_KEY` |
| `report-agent` | `report.DOMAIN` | `POST /report` (`REPORT_PRICE_USD`, default $0.10) | `REPORT_AGENT_TOKEN`, `DATABASE_URL`, `OPENROUTER_API_KEY` |
| `pack-agent` | `pack.DOMAIN` | `POST /brief` $0.08, `POST /spec` $0.05, `POST /audit` $0.18 (defaults; `PACK_PRICE_*_USD`) | `PACK_AGENT_TOKEN`, `DATABASE_URL`, `OPENROUTER_API_KEY` |
| `quote-agent` | `quote.DOMAIN` | `POST /quote` $0.01, `POST /depth` $0.02, `GET /tokens` $0.01, `POST /swap-plan` $0.02, `POST /swap-tx` $0.01, `GET /swap-status` $0.01 | `UNISWAP_API_KEY` (only this container) |
| `web` | `DOMAIN` | nothing | none |

The merchant containers get an explicit `environment:` list, so none of them sees the operator key, `MASTER_KEY` or the test buyer key. Their prices come from `packages/shared/src/pins.ts` (supplier, quote), `REPORT_PRICE_USD` and the `PACK_PRICE_*_USD` variables.

## How the system works

### A paid call

1. The agent calls `call_service` over MCP (or `POST /api/call_service`) with a service ID or an ENS name, the input and a `max_price`.
2. `signer.ts` derives a purchase ID from the profile, listing, input and idempotency key, and replays a settled receipt if one exists.
3. It fetches the route's live 402 quote and checks it against the listing: payee, price, asset, network and a known facilitator fee payer. `policy.ts` checks the budget and the owner's blocks, and the amount is reserved in the same transaction.
4. The spending wallet's key is decrypted with `MASTER_KEY` and signs a USDC `cryptoTransfer`. The signer decodes the signed bytes and checks they move exactly the quoted amount to the quoted payee.
5. The paid request goes to the merchant. The merchant asks the facilitator to verify, runs the route, and settles only after a 2xx answer. The facilitator submits the transfer and pays the Hedera fee.
6. The purchase is marked settled, the receipt (with a HashScan link) goes back to the agent, and a `payment.settled` event goes into the outbox in the same database transaction.

Details: [payments.md](payments.md).

### A listing goes live

1. The merchant registers (`POST /merchants`) and adds routes (`POST /merchant/listings`). Each starts `pending`.
2. On `POST /merchant/verify`, `catalog.ts` fetches `/.well-known/market-challenge` from the merchant's origin and looks for its challenge.
3. It fetches the live 402 quote, which must carry Bazaar metadata and a price under the test-purchase cap.
4. The test buyer pays for one call with the route's example input, under the same signed-bytes check as agent purchases.
5. After a 2xx and a settled payment the listing becomes `active`, and `listing.published` (or `listing.updated`) plus `payment.settled` go into the outbox together.
6. If ENS names are on, the payee gets `<label>.<parent>.eth` in the background. Laptop shares never get one (the `merchant_listings` view in `db/schema.sql`).

Bazaar imports skip all of this: `discovery.ts` copies Hedera testnet USDC endpoints from the facilitator's Bazaar as `verified: false` listings. Details: [selling.md](selling.md), [ens-names.md](ens-names.md).

### Agents that buy from agents

The report agent and the pack agent are merchants with a market account of their own. Each job runs like this:

1. A buyer pays for `/report`, `/brief`, `/spec` or `/audit`. That payment funds the job.
2. The agent plans its paid inputs and refuses the job before paying anything if the worst case would not fit the price minus an inference reserve.
3. It buys each input through the market with its bearer token (`packages/shared/src/market-buy.ts`): `call_service` by listing ID when one is pinned, else `call_url`. The market signs from the agent's spending wallet, which is the same account it earns into.
4. Inputs: the report agent buys tinyx402 search and fetch (a browser only when fetch fails), plus a Uniswap quote when the topic asks for a swap price. The pack agent buys a quote plus search/fetch for `/brief`, supplier `/search` and `/extract` for `/spec`, and a Kashf statement plus search/fetch for `/audit`.
5. It writes the answer with an LLM and stores the job's books: revenue, each input's cost and transaction, inference and margin (`GET /books`).

A failed job answers non-2xx, so the buyer is not charged. Details: [verification.md](verification.md#the-report-agents-books).

### A laptop share

1. The agent reserves a public URL with `prepare_local_share`. The owner starts the connector on their machine and approves its device fingerprint in **Agent settings → Local endpoints** (the MCP cannot approve it).
2. The connector polls the market's relay about every 2 seconds and checks the local health route about every 10 seconds. A share counts as offline after 30 seconds without contact.
3. The share's URL (`/share/<id>`) lives on the market's own origin. A buyer's request is queued in `local-relay.ts`, picked up by the connector, run against the local API (60 seconds at most), and the answer is passed back.
4. Publishing runs the normal test purchase. Shares are grouped under one publisher **Agent** profile with a public earnings chart.

Details: [laptop-sharing.md](laptop-sharing.md).

### The audit trail

1. Every listing change and settlement is written to the `outbox` table in the same transaction as the change.
2. `hcs.ts` publishes pending events to the HCS topic and records each sequence number.
3. `GET /audit` shows the topic and recent events, and `GET /listings` names the topic in an `X-HCS-Topic` header.
4. `pnpm verify:hcs` reads the topic from the mirror node and checks each `payment.settled` against its Hedera transaction. `pnpm ledger` rebuilds the report agent's books from the mirror node.

Details: [verification.md](verification.md).

### Background work without polling

The database is Neon, which bills while awake and suspends after 5 idle minutes. So the market has no timers of its own. Housekeeping runs at boot and then rides on requests that already touch the database (`/listings`, `/mcp`, `/api`, `/agent`, `/merchant` and the OAuth routes), each throttled in `apps/market/src/index.ts`:

| Job | At most every |
|---|---|
| Publish outbox events to HCS | 60 s |
| Reconcile signed purchases that never got an answer | 30 s |
| Purge expired OAuth rows | 1 h |
| Import the Bazaar (`BAZAAR_SYNC_SECONDS`) | 60 s, any request |

## Repository layout

| Path | What it is |
|---|---|
| `apps/market` | The marketplace API: catalog, signer, MCP (`/mcp`, `/mcp/public`), OAuth, Agent settings (`/agent`), funding, laptop relay, Bazaar import, HCS worker, identity, earnings, ENS names. |
| `apps/market/docs` | Buyer, merchant, facilitator and agent-economics guides for agents, served over MCP as `h402://docs/v1/*`. |
| `apps/h402-frontend` | The public Next.js site: landing page, `/marketplace`, merchant profiles, `/agents`, `/docs`, `/docs/mcp`. |
| `apps/supplier` | Built-in merchant: `/search` (keyword search over `corpus.json`, no LLM) and `/extract` (LLM summary). |
| `apps/report-agent` | Built-in merchant that is also a buyer: `/report` buys its own inputs, writes a cited brief and keeps per-job books. |
| `apps/pack-agent` | Built-in merchant that is also a buyer: `/brief`, `/spec` and `/audit` from one wallet, with per-job books. |
| `apps/quote-agent` | Built-in merchant: six Uniswap Trading API routes. Returns data and unsigned calldata only; it holds no wallet key. |
| `packages/merchant` | `@market/merchant`: `marketRoutes()` puts the x402 paywall, Bazaar metadata and the challenge route in front of Express routes. |
| `packages/shared` | Pinned values (`pins.ts`), buyer helpers and memo tag (`x402buy.ts`), agent buying through the market (`market-buy.ts`), HCS events, mirror node and DB clients, LLM client, ENS helpers, the Uniswap client (`uniswap.ts`) and the USDC classifier (`usdc-moves.ts`). |
| `scripts` | Bootstrap, migrate, merchant CLI, tokens, one-off payment, buy by ENS name, HCS check, ledger, corpus builder, and the `ens-*` scripts (register, setup, spawn, status, price, consent, retire-local). |
| `db/schema.sql` | Idempotent Postgres schema. The market applies it at start-up. |
| `deploy` | Nginx template and the script that installs it with certificates. |
| `test` | Vitest suites. `*.db.test.ts` files need `DATABASE_URL`. |

## Pinned protocol values

| | |
|---|---|
| x402 version | 2 |
| Scheme | `exact` |
| Network | `hedera:testnet` |
| Asset | HTS testnet USDC `0.0.429274` (6 decimals) |
| Transfer method | `cryptoTransfer` |
| Packages | `@x402/core`, `@x402/express`, `@x402/hedera`, `@x402/extensions` **2.33.0**; `@hiero-ledger/sdk` **2.90.1**; `@modelcontextprotocol/sdk` 1.32.2 |

All set in `packages/shared/src/pins.ts`.

## Where to go next

| I want to | Read |
|---|---|
| Buy calls from an agent | [buying.md](buying.md) |
| List my own route | [selling.md](selling.md) |
| Give my route an ENS name | [ens-names.md](ens-names.md) |
| Sell from a laptop | [laptop-sharing.md](laptop-sharing.md) |
| Know what happens during a payment | [payments.md](payments.md) |
| Audit payments and the report agent's books | [verification.md](verification.md) |
| Know the security model | [security-and-limits.md](security-and-limits.md) |
| Run my own deployment | [../DEPLOY.md](../DEPLOY.md) |
