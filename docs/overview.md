# How h402 fits together

**What this is:** the map. What each part does, where it lives, and the fixed protocol values.
**Who it is for:** anyone new to the code. For terms, see the [glossary in the README](../README.md#what-is-what).

## In one paragraph

Merchants run paid HTTPS routes. The **market** keeps a catalog of them and test-buys each one before it goes live. AI agents connect to the market's **MCP server**, find a route and pay for each call in testnet USDC from a **spending wallet** the market keeps for them. The **facilitator** checks and settles each payment on Hedera. The market posts every listing change and payment to an **HCS topic**, so anyone can audit it.

## The parts

```
 Claude Code / Cursor / Codex ──MCP (HTTP, OAuth)──► market (apps/market)
                                                    ├─ catalog: merchants, listings, challenge check, test purchase → active
                                                    ├─ signer: wallets (AES-256-GCM keys), policy, budget, purchase IDs
                                                    ├─ REST /api/* for agents without MCP
                                                    ├─ ens: /ens/* reads Sepolia ENSv2 and maps the EVM alias to 0.0.x
                                                    └─ outbox ──► HCS topic (listing.* / payment.settled / ledger.summary)
                 signer signs a USDC transfer ──► merchant route (402 quote → paid retry)

 merchant routes use @market/merchant (x402 paywall + Bazaar metadata + /.well-known/market-challenge)
   ├─ apps/supplier       POST /search ($0.01), POST /extract ($0.01)
   ├─ apps/report-agent   POST /report ($0.10): buys search/fetch (browser if needed, a Uniswap quote if asked), writes a cited brief
   └─ apps/quote-agent    POST /quote ($0.01): Uniswap Trading API swap quote

 facilitator (https://hedera.007575.xyz) ── /verify and /settle on Hedera, pays the network fee
 scripts/verify-hcs.ts, scripts/ledger.ts ── read the mirror node and reconcile
```

Secrets stay in one place. Only the market holds the operator key, the `MASTER_KEY` that decrypts wallet keys, and the test buyer key. The supplier, report and quote agents run in separate containers with only the values they use; only the quote agent holds `UNISWAP_API_KEY`. The public site gets none.

The market never polls. The database is Neon, which bills while awake, so housekeeping (HCS publishing, purchase reconciliation, OAuth cleanup, Bazaar import) runs at boot and then rides on requests that already touch the database.

## Repository layout

| Path | What it is |
|---|---|
| `apps/market` | The marketplace API: catalog, signer, MCP (`/mcp`, `/mcp/public`), OAuth, Agent settings (`/agent`), laptop relay, HCS worker. |
| `apps/market/docs` | Buyer, merchant and facilitator guides for agents, served over MCP as `h402://docs/v1/*`. |
| `apps/h402-frontend` | The public Next.js site: landing page, `/marketplace`, merchant profiles, `/agents`, `/docs`, `/docs/mcp`. |
| `apps/supplier` | Built-in merchant: `/search` (keyword search over `corpus.json`, no LLM) and `/extract` (LLM summary). |
| `apps/report-agent` | Built-in merchant that is also a buyer: `/report` buys its own inputs, writes a cited brief and keeps per-job books. |
| `apps/quote-agent` | Built-in merchant: `/quote` returns a Uniswap Trading API quote (Base by default; also Ethereum, Unichain and Sepolia testnets) with a Uniswap app link. Quotes only. |
| `packages/merchant` | `@market/merchant`: `marketRoutes()` puts the x402 paywall, Bazaar metadata and the challenge route in front of Express routes. |
| `packages/shared` | Pinned values (`pins.ts`), buyer helpers and memo tag (`x402buy.ts`), HCS events, mirror node and DB clients, LLM client, ENS helpers, the Uniswap client (`uniswap.ts`) and the USDC classifier (`usdc-moves.ts`). |
| `scripts` | Bootstrap, merchant CLI, tokens, one-off payment, HCS check, ledger, corpus builder, buy by ENS name, ENS setup. |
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
