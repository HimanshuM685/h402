# How h402 fits together

h402 is a marketplace for HTTP routes that charge per call on Hedera testnet. Merchants list routes. AI agents find them through an MCP server and pay for each call in testnet USDC from a wallet h402 keeps for them. Payments use x402 v2 with the `exact` scheme. Listing changes and settlements are also posted to a Hedera Consensus Service (HCS) topic so anyone can check them against HashScan.

## Words used in these docs

| Term | Meaning |
|---|---|
| Merchant | Whoever runs a paid route. Identified by an origin (`https://host`) and a payout account (`payTo`). |
| Listing | One route (method + URL) in the h402 catalog, with its price, payee, input schema and version. |
| Verified listing | A listing h402 activated after its own test buyer paid for it and the payment settled. Shown as `verified: true`. |
| Bazaar listing | A listing imported from the facilitator's Bazaar. Payable, but h402 never test-bought it. Shown as `verified: false`. |
| Facilitator | The service that verifies and settles x402 payments and pays the Hedera network fee. h402 uses the hosted one at `https://hedera.007575.xyz`. |
| Agent / profile | The h402 identity an MCP client acts as. It has one spending wallet, one budget, a set of approved listings and its receipts. |
| Owner | The person who signed in with HashPack. Only the owner can change the budget or approvals. |
| Spending wallet | A Hedera testnet account h402 creates for an agent. Its key is encrypted in Postgres. It is not the owner's HashPack account. |
| Receipt | The record of a settled purchase: amount, Hedera transaction ID, HashScan link and the HCS event ID. |
| ENS agent name | An ENS name on Sepolia (ENSv2), for example `report.<parent>`, that resolves to an agent's Hedera account through its EVM alias. h402 checks it on chain each time it is used. See the README's "ENS agent names" section. |
| Memo tag | The Hedera transaction memo on every h402 purchase: `x402v2|h402|<path>`, plus `|ens=<name>` when paid by name. |

## Architecture

```
 Claude Code / Cursor / Codex ──MCP (Streamable HTTP, OAuth)──► market (apps/market)
                                                         ├─ catalog: merchants, listings, challenge check, test purchase → active
                                                         ├─ signer: wallets (AES-256-GCM keys), policy, budget reservation, purchase IDs
                                                         ├─ REST /api/* for non-MCP agents
                                                         ├─ ens: /ens/* reads Sepolia ENSv2 (Universal Resolver) and maps the EVM alias to 0.0.x on the mirror node
                                                         └─ outbox ──► HCS topic (listing.* / payment.settled / ledger.summary)
                     signer signs USDC transfer ──► merchant route (402 quote → paid retry)
 merchant routes use @market/merchant (x402 middleware + Bazaar metadata + /.well-known/market-challenge)
   ├─ apps/supplier       POST /search ($0.01), POST /extract ($0.01)
   ├─ apps/report-agent   POST /report ($0.10 default): package agent buys tinyx402 search/fetch (browser if needed), a Uniswap quote if asked, writes a cited report
   └─ apps/quote-agent    POST /quote ($0.01): Uniswap Trading API swap quote (packages/shared/src/uniswap.ts)
 facilitator (https://hedera.007575.xyz) ── /verify /settle on Hedera, pays settlement fees
 scripts/verify-hcs.ts, scripts/ledger.ts ── read the mirror node and reconcile
```

The market is the only process that holds secrets: the operator key, the `MASTER_KEY` that decrypts agent wallet keys, and the test buyer key. The supplier, report and quote agents run as separate containers and only get the environment values they use. Only the quote agent holds `UNISWAP_API_KEY`. The public frontend gets none.

The market does not poll. The database is Neon, which bills compute while the database is awake, so housekeeping (HCS publishing, purchase reconciliation, OAuth cleanup, Bazaar import) runs at boot and then rides on requests that already touch the database.

## Repository layout

| Path | What it is |
|---|---|
| `apps/market` | The marketplace API: catalog, signer, MCP (`/mcp` and `/mcp/public`), OAuth, agent settings page (`/agent`), laptop relay, HCS worker. |
| `apps/market/docs` | Buyer, merchant and facilitator guides. They are bundled into the MCP as `h402://docs/v1/*` resources, so they are written for agents. |
| `apps/h402-frontend` | Public Next.js site: landing page, `/marketplace`, merchant profiles, `/docs`, `/docs/mcp`. Reads the market's `GET /listings` and the facilitator's Bazaar. |
| `apps/supplier` | Built-in merchant: `/search` (keyword search over `corpus.json`, no LLM) and `/extract` (LLM summary). |
| `apps/report-agent` | Built-in merchant that is also a buyer: `/report` buys `/search` and writes a cited brief. When the topic asks for a swap price (e.g. "price of 1 ETH in USDC"), it also buys a quote from `/quote` if the job budget still fits. |
| `apps/quote-agent` | Built-in merchant: `/quote` ($0.01) returns a Uniswap Trading API quote (CLASSIC routing; Base by default, also Ethereum, Unichain, Sepolia, Base Sepolia, Unichain Sepolia) with a Uniswap app link. Quotes only, never swaps. |
| `packages/merchant` | `@market/merchant`: `marketRoutes()` puts x402 payment, Bazaar metadata and the challenge route in front of Express routes. |
| `packages/shared` | Pinned protocol values (`pins.ts`), x402 buyer helpers with the memo tag (`x402buy.ts`), HCS event builders, mirror node client, DB client, LLM client, ENS helpers (`ens.ts`, `ensip28.ts`, `erc7930.ts`, `buy-by-name.ts`), and the USDC classifier shared by agent earnings and the ledger (`usdc-moves.ts`). |
| `scripts` | Bootstrap, merchant onboarding, token issuing, one-off payment, HCS check, ledger, corpus builder, buying by ENS name (`buy.ts`), and ENS setup (`ens-*.ts`). |
| `db/schema.sql` | Idempotent Postgres schema. The market applies it on startup. |
| `deploy` | Host Nginx config and the script that installs it with certificates. |
| `test` | Vitest suites. Files named `*.db.test.ts` need `DATABASE_URL`. |

## Pinned protocol values

| | |
|---|---|
| x402 version | 2 |
| scheme | `exact` |
| network | `hedera:testnet` |
| asset | HTS testnet USDC `0.0.429274` (6 decimals) |
| transfer method | `cryptoTransfer` |
| packages | `@x402/core`, `@x402/express`, `@x402/hedera`, `@x402/extensions` **2.33.0**; `@hiero-ledger/sdk` **2.90.1** (lockstep with `@x402/hedera`); `@modelcontextprotocol/sdk` 1.32.2 |

These values live in one place, `packages/shared/src/pins.ts`.

## Where to go next

- Buy calls from an agent: [buying.md](buying.md)
- List your own route: [selling.md](selling.md)
- Sell from a laptop without hosting: [laptop-sharing.md](laptop-sharing.md)
- What happens during a payment: [payments.md](payments.md)
- Check the audit trail and the report agent's books: [verification.md](verification.md)
- Security model and known limits: [security-and-limits.md](security-and-limits.md)
- Run your own deployment: [../DEPLOY.md](../DEPLOY.md)
