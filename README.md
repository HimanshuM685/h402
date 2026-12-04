# h402

A marketplace for paid HTTP routes on Hedera. Merchants list routes that charge per call. An AI agent (Claude Code, Codex) finds and calls those routes through a remote MCP server and pays in testnet USDC from its own wallet, which persists per account. Payments use **x402 v2** (`exact` scheme) on `hedera:testnet`. Every listing change and every settlement is also posted to a **Hedera Consensus Service** topic, so anyone can check it against HashScan.

Agents call the endpoints. People connect the MCP, fund the agent’s wallet, and review the results.

## h4o2 marketplace plan

h4o2 (Hedera for You 2) is the public directory for paid Hedera APIs. The browser app lives in `apps/h402-frontend`. It uses the market’s active catalog and is available without a user account.

- [x] Create a dedicated Next.js frontend workspace.
- [x] Connect endpoint names and merchant wallet search to the existing catalog interface.
- [x] Build the landing page and interactive prism.
- [x] Build the searchable endpoint directory and details.
- [x] Verify the frontend against a local catalog and document deployment.
- [x] Review GoPlausible and x402scan merchant discovery and adopt lowercase h4o2 branding.
- [x] Add a wallet-centered merchant directory, sorting, and improved catalog navigation.
- [x] Add a Docs page for the catalog, route metadata, and verification flow.
- [x] Verify the updated UI against the local catalog.
- [ ] Build the h4o2 facilitator (@HimanshuM685).
- [ ] After the facilitator is ready, connect it to the marketplace and build the MCP integration (@notlevi911).

The production build and browser checks passed against a local catalog with three activated routes. The local run used a simulated facilitator and inference provider. Browser checks covered desktop and mobile layouts, search and filters, wallet copy, and the prism’s 2D fallback.

The updated directory was checked in desktop and narrow browser layouts. Wallet search and drill-down work against the local catalog. A 53-endpoint fixture verified pagination, sorting across catalog pages, and merchant counts. The Docs page records today’s CLI registration flow while facilitator-driven discovery is pending.

### Run the marketplace frontend

Start the market with the testnet setup below, including `pnpm migrate`, then start Next.js from the repository root.

```bash
pnpm install --frozen-lockfile
MARKET_API_URL=http://127.0.0.1:4000 pnpm --filter @h402/frontend dev
```

Open `http://localhost:3000` for the landing page, `/marketplace` for the directory, or `/docs` for the public guide. The directory reads active listings from the market’s public `GET /listings` API at request time. Search by endpoint name, merchant name, payout account, or route. Sort the directory and filter by HTTP method. Switch to Merchants to browse by payout wallet and see how many active endpoints use it. Expand an endpoint to see its URL, payout wallet, and any published schema or example.

### Name a merchant endpoint

Set `name` alongside `price` and `description` in a route passed to `marketRoutes()` from `@market/merchant`. The merchant sets its payout account with `payTo`.

```ts
marketRoutes({
  payTo: "0.0.1234",
  routes: {
    "POST /search": {
      name: "Knowledge Search",
      price: "$0.002",
      description: "Search Hedera documentation",
      input: { query: "Hedera consensus" },
      inputSchema: {
        type: "object",
        properties: { query: { type: "string" } },
        required: ["query"],
      },
      outputExample: { passages: [] },
    },
  },
})
```

Register and verify the route using the existing merchant commands below. When the route passes verification, the directory uses its verified payment quote for the name and payout wallet. Existing unnamed listings display a title derived from the route. Re-submit and verify an existing listing to pick up a new name. Installing the merchant package adds the discovery metadata. Automatic facilitator discovery is a later milestone.

### Deploy the frontend

Deploy `apps/h402-frontend` as a Next.js app on a host that supports server rendering. Set the project root to that directory, keep the pnpm workspace and root lockfile available to the host, and set `MARKET_API_URL` to the reachable URL of the market service. The variable is read on the server. The frontend only needs the public catalog URL.

To build and serve the production bundle yourself, install from the repository root first.

```bash
pnpm --filter @h402/frontend build
MARKET_API_URL=https://your-market-host pnpm --filter @h402/frontend start
```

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

## Architecture

```
 Claude Code / Codex ──MCP (Streamable HTTP, bearer)──► market (apps/market)
                                                         ├─ catalog: merchants, listings, challenge check, test purchase → active
                                                         ├─ signer: wallets (AES-256-GCM keys), policy, budget reservation, purchase IDs
                                                         ├─ REST /api/* for non-MCP agents
                                                         └─ outbox ──► HCS topic (listing.* / payment.settled / ledger.summary)
                     signer signs USDC transfer ──► merchant route (402 quote → paid retry)
 merchant routes use @market/merchant (x402 middleware + Bazaar metadata + /.well-known/market-challenge)
   ├─ apps/supplier       POST /search ($0.002), POST /extract ($0.005)
   └─ apps/report-agent   POST /report ($0.05): buys /search with the same account it earns into, writes a cited report
 facilitator (Amnt, self-hosted or hosted) ── /verify /settle on Hedera, pays settlement fees
 scripts/verify-hcs.ts, scripts/ledger.ts ── read the mirror node and reconcile
```

**How a call is paid** (`apps/market/src/signer.ts`):
1. Load the active listing and check the input against its JSON Schema.
2. Durable purchase ID = sha256(profile, listing, canonical input, idempotency key, or the current 5-minute bucket; without a key the previous bucket is checked too). If that purchase has already settled, return the stored receipt **and the stored result**, and do not sign again.
3. Get the live 402 quote. Policy check (`policy.ts`): network, asset and scheme must match the pins; `payTo` must be the payee approved when the listing was activated; amount ≤ min(max_price, listing price); `feePayer` must be a known facilitator signer.
4. Reserve budget and claim the purchase with an owner token, atomically (`spent + reserved + amount <= limit`). If the reservation fails, the call is refused and nothing is signed.
5. Sign, then **decode the signed bytes** and check they move exactly `amount` USDC from payer to `payTo` and nothing else. Store the tx ID (state `signed`) before sending; only the owner of the reservation may do this.
6. Send (no redirects; GET input goes in the query string). Any 2xx/3xx counts as delivered, because that is what `@x402/express` settles. The receipt uses **our** signed tx ID, never the merchant's header.
7. If the route fails, or the outcome is unclear, the purchase stays `signed` with its budget held. The signed transfer is valid for up to 180 s, so a background reconciler checks the mirror node: it settles the purchase if the transfer landed, and releases it only once it can no longer land. A retry with the same key waits instead of paying twice.

**How a listing goes live** (`apps/market/src/catalog.ts`): the merchant registers and gets a challenge, which it serves at `/.well-known/market-challenge`. The marketplace checks the challenge, claims each pending listing (so concurrent verifies never double-buy), reads the 402 quote and Bazaar metadata, and makes a test purchase with its own test buyer. That purchase is capped (`TEST_PURCHASE_MAX_USD`, default $0.01) and goes through the same signed-bytes check. Only after it settles does the listing become `active`; `listing.published` (or `listing.updated` on re-verification) and `payment.settled` go into the outbox in the same DB transaction. Re-submitting a route (price or method change, re-enable after disable) sends it back to `pending`. Each merchant may have at most `MAX_LISTINGS_PER_MERCHANT` listings.

## Facilitator

@HimanshuM685 owns the full h4o2 facilitator implementation.

## MCP

Once Himanshu finishes the facilitator, @notlevi911 will build the MCP integration and connect it to the marketplace and facilitator. The current testnet MCP demo uses per-account bearer tokens and exposes `search_services`, `call_service`, and `wallet_status`. The flow below describes the planned integration.

### Connect and keep the same wallet

1. **Connect from an existing Claude or Cursor account.** The user adds the h4o2 MCP server while already signed in to Claude or Cursor. The host shares the account’s verified email through a supported identity integration. h4o2 uses that existing host account for the connection, with no separate Google or h4o2 sign-in.
2. **Provision the wallet and agent identity.** On the first verified connection from a host account, h4o2 creates a dedicated Hedera testnet wallet and associates it with testnet USDC. It registers the agent with the ERC-8004 Identity Registry on Hedera testnet and saves the registry and agent ID alongside the wallet’s Hedera account ID. [ERC-8004 identity standard](https://eips.ethereum.org/EIPS/eip-8004#identity-registry) · [Hedera testnet registry deployment](https://github.com/erc-8004/erc-8004-contracts#hedera-testnet)
3. **Reuse the profile across sessions.** The same account in the same host gets the same wallet, on-chain agent ID, and spending budget across chats, workspaces, and reconnects. Claude accounts and Cursor accounts are mapped separately. `wallet_status` should show the wallet account ID, agent ID, balance, and budget.

This flow depends on each host supplying a verified account identity. The standard MCP handshake identifies the client application and its capabilities. Claude documents managed identity sharing for supported organization connectors. Confirm the available integration for each Claude and Cursor client before enabling automatic wallet linking there. [MCP initialization](https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle#initialization) · [Claude managed connector authorization](https://support.claude.com/en/articles/15537633-auto-connect-your-organization-s-apps-to-claude)

### Fund the wallet and call paid endpoints

1. On first use of an unfunded wallet, or when the balance falls short of a requested call, the MCP returns a funding prompt the agent can show the user. Include the Hedera testnet account ID, testnet USDC token `0.0.429274`, and a faucet link. A host that can show images may also display a QR code for the receiving address. The user funds the wallet, and the agent checks the balance again before retrying. [Circle testnet faucet](https://faucet.circle.com/)
2. When the user asks the agent to use a marketplace or compatible Hedera x402 endpoint, the MCP looks it up in the verified catalog. The signer checks the live quote, approved payout address, price limit, and remaining budget, then pays using that agent’s wallet. The tool returns the endpoint output and a payment receipt with the Hedera transaction ID and HashScan link. A retry of a settled purchase reuses its receipt.

### Developer docs available through MCP

Expose the h4o2 docs through versioned MCP resources that agents can discover and read. Keep those resources aligned with the public marketplace docs and the facilitator specification. Add a guide or MCP prompt for building a h4o2 endpoint that directs the agent to both sources before it writes the integration. [MCP resources specification](https://modelcontextprotocol.io/specification/latest/server/resources)

- **Facilitator specification.** Cover how to configure a compatible Hedera endpoint, declare x402 payment terms, return a payment quote, and get the route discovered and verified.
- **Marketplace listing guide.** Cover how to set the merchant display name, payout wallet, and optional PNG logo, plus the endpoint name, description, URL, HTTP method, price, request schema, and response example. Explain how the marketplace groups endpoints by the wallet that receives payment. [Marketplace publishing docs](apps/h402-frontend/app/docs/page.tsx)
- **Buyer guide.** Cover connecting from an MCP client, funding the testnet wallet, searching for an endpoint, making a paid call, and reading the receipt.

### Suggested implementation

Keep MCP inside the existing market service for the first testnet release. The `/mcp` transport can remain stateless because account, wallet, and purchase state live in Postgres. The marketplace and MCP use the same catalog, and both MCP and REST paid calls go through the same signer and spending policy.

| Component | Responsibility |
|---|---|
| MCP entry point (`apps/market/src/mcp.ts`) | Serve Streamable HTTP over `/mcp`. Verify the caller on each request, register tools such as `search_services`, `wallet_status`, and `call_service`, and expose versioned documentation resources. |
| Host identity and provisioning | Validate the host-provided identity, resolve it to a profile, and create the wallet and ERC-8004 registration as retryable steps. Record each confirmed result so a reconnect can resume provisioning without creating duplicates. |
| Catalog and facilitator | Reuse `catalog.ts` for discovery and approved listing data. Connect to the new facilitator for x402 verification and settlement once its interface is ready. |
| Wallet signer (`signer.ts` and `policy.ts`) | Own private-key access, check quotes and signed transfers, reserve budgets, and reconcile purchases whose settlement outcome is unclear. Return results and receipts to MCP. |

**Database.** Reuse the existing managed Postgres database. Extend `profiles` with the agent registry reference, agent ID, and provisioning state. Use the trusted host issuer and stable account ID as the unique identity, and keep the host-verified email as a private account label where needed. Reuse `wallet_keys` for encrypted signing material, `budgets` for spending, `purchases` for idempotency and receipts, and `outbox` for HCS events. Use database constraints and transactional claims so concurrent sessions share one provisioning job and one budget reservation per purchase. [Current schema](db/schema.sql)

**Security.**

- **Identity and access.** Verify the signature, trusted issuer, audience, and expiry of host-issued credentials. Require a verified host account for wallet access. Treat the email as profile data. Keep it out of public listings, registry metadata, HCS events, and logs. Separate permissions to read wallet status and authorize paid calls. [MCP authorization](https://modelcontextprotocol.io/specification/latest/basic/authorization)
- **Custody and hashing.** Encrypt private keys because the signer needs them to sign. For a hosted service, use AES-256-GCM with a unique nonce for each encryption and a per-wallet data key protected by a managed KMS. Store the ciphertext, nonce, authentication tag, and wrapped data key in Postgres. Give only the signer permission to decrypt, keep plaintext keys out of responses and logs, and plan key rotation and restore checks. If the demo’s random bearer tokens are retained, store only their hashes. [OWASP cryptographic storage](https://cheatsheetseries.owasp.org/cheatsheets/Cryptographic_Storage_Cheat_Sheet.html)
- **Payments and merchant traffic.** Start with testnet credentials and explicit per-call and per-wallet limits. Before sending a transaction, check the route’s approved payee, asset, network, facilitator, and total debit. Retry with the same purchase ID and reconcile ambiguous settlements before releasing the reservation. Restrict outbound merchant requests to approved public HTTPS routes and block private-network destinations and redirects. Treat merchant responses as data and keep them outside the authorization and budget decisions.

**Deployment.** Run the market container behind Caddy or a managed HTTPS proxy and expose `https://<market-host>/mcp`. Deploy the marketplace frontend separately with `MARKET_API_URL` pointing to the market. Use managed Postgres over TLS with backups, apply versioned migrations before rollout, and inject database and operator credentials from a secret manager. For the hosted rollout, run the signer as a private worker with its own runtime identity so its KMS permissions are separate from the public market service. Keep the first rollout to a single market instance until reconciliation and HCS publishing can safely coordinate across replicas. Monitor wallet provisioning, payment failures, and outbox backlog without logging credentials or private account data. [Current deployment configuration](deploy/docker-compose.yml)

**Build order.** After the facilitator is ready, verify the supported Claude and Cursor identity paths first. Then wire wallet provisioning, agent registration, and documentation resources. Connect the paid-call path to the facilitator and test reconnects, concurrent first use, funding, repeated purchase IDs, and ambiguous settlement. Deploy on Hedera testnet and verify a real paid call and its receipt before widening access.

## Setup

Requirements: Node 22, pnpm 9, a Neon (or any Postgres) `DATABASE_URL`, a testnet account from portal.hedera.com, and an OpenRouter key.

```bash
pnpm install
cp .env.example .env            # fill OPERATOR_ID/KEY, DATABASE_URL, MASTER_KEY (openssl rand -hex 32), OPENROUTER_API_KEY
pnpm setup:accounts             # creates BUYER, SUPPLIER, REPORT, FEEPAYER, TESTBUYER and associates USDC; paste output into .env
# fund BUYER, TESTBUYER, REPORT with testnet USDC: https://faucet.circle.com (Hedera Testnet)
pnpm migrate
pnpm topic:create               # paste HCS_TOPIC_ID into .env

pnpm supplier &                 # :4021
pnpm pay:once                   # step 1: one paid call, prints HashScan link
pnpm market &                   # :4000
pnpm merchant register supplier http://localhost:4021 'POST /search' 'POST /extract'
#   set MARKET_CHALLENGE=<printed> for the supplier, restart it, then:
pnpm merchant verify <merchant token>

pnpm import:wallet report-agent $REPORT_ID $REPORT_KEY 5     # → REPORT_AGENT_TOKEN
pnpm report &                   # :4022, register + verify it the same way ('POST /report')
pnpm token my-agent             # bearer token for your MCP client
```

Connect an agent:

```bash
claude mcp add --transport http h402 https://<market-host>/mcp --header "Authorization: Bearer <token>"
codex mcp add h402 --url https://<market-host>/mcp --bearer-token-env-var H402_TOKEN
```

Tools: `search_services(query, max_price?)`, `call_service(service_id, input, max_price, idempotency_key?)`, `wallet_status()`.

For buyers that don't use MCP, see `scripts/buyer-example.ts` (about 20 lines, uses only the x402 packages).

Deploy: `deploy/docker-compose.yml` runs market, supplier, report-agent, the Amnt facilitator and Caddy for TLS on one VM.

## Verification

```bash
pnpm test                       # policy, merchant settle-after-success; DB tests need DATABASE_URL; RUN_TESTNET=1 adds the 10-parallel wallet test
pnpm verify:hcs                 # reads the topic from the mirror; checks each payment.settled against its transaction; exits 1 on mismatch or gap
pnpm ledger --publish           # report-agent ledger, reconciled with the mirror, ledger hash posted to HCS
```

HCS topic: `TBD` · Example transactions: `TBD`

## Economic model (report agent)

| Line | Source | Definition |
|---|---|---|
| Revenue (outside) | mirror node | x402 settlements paid **to** the agent account by counterparties labelled `outside` |
| Revenue (ours) | mirror node | the same, from our own accounts (test buyer, demo buyer). Not counted toward the prize claim |
| Supplier payments | mirror node + DB | x402 payments **from** the agent account. Each must match a settled DB purchase, and every DB purchase must match one of these |
| Inference | `agent_costs` | OpenRouter `usage.cost` per call. Off-chain estimate; the provider is not paid on-chain |
| Fees | mirror node | HBAR fees paid by the agent account, at an assumed `HBAR_USD`. x402 settlement fees are paid by the facilitator, so they are 0 for the agent |
| Subsidies | mirror node | USDC/HBAR we transferred in directly. Shown separately; never counted as revenue |

Net margin = revenue − supplier − inference − fees, reported both with and without our own revenue.

## Third-party code

- The landing page’s rounded prism geometry is adapted from [Vercel’s vgpu](https://github.com/vercel-labs/vgpu) under the [MIT license](apps/h402-frontend/lib/prism/VGPU-LICENSE).
- Amnt x402 facilitator (MIT), github.com/BelgacemElbar/amnt-x402-facilitator @ `80d0f78`. Built unmodified in docker-compose.
- x402 packages (Apache-2.0), Hiero SDK (Apache-2.0), MCP TypeScript SDK (MIT), Express, postgres.js, Ajv, zod.
- `apps/supplier/corpus.json`: chunks of public x402 specs (x402-foundation/x402) and docs.hedera.com pages, fetched by `scripts/build-corpus.ts`.

## AI use

Code was written with Claude Code (Anthropic) under human direction. The report agent and `/extract` call LLMs through OpenRouter.

## Limits

- HCS records what the marketplace reported and when. HashScan shows the payment independently. A marketplace that leaves events out cannot be proven wrong by HCS alone.
- Settling only after a 2xx means the buyer pays only for delivered responses. It does not prove the response was good.
- The current demo stores custodial keys encrypted in Postgres with a master key from the environment. The hosted design calls for managed KMS and an isolated signer.
- The current MCP demo uses per-account bearer tokens. Host-provided identity is planned.
- Everything runs on testnet.
