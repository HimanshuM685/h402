# h402

A marketplace for paid HTTP routes on Hedera. Merchants list routes that charge per call. An AI agent (Claude Code, Codex) finds and calls those routes through a remote MCP server and pays in testnet USDC from its own wallet, which persists per account. Payments use **x402 v2** (`exact` scheme) on `hedera:testnet`. Every listing change and every settlement is also posted to a **Hedera Consensus Service** topic, so anyone can check it against HashScan.

Agents call the endpoints. People connect the MCP, fund the agent’s wallet, and review the results.

## h402 marketplace plan

h402 is the public directory for paid Hedera APIs. The browser app lives in `apps/h402-frontend`. It uses the market’s active catalog and is available without a user account.

- [x] Create a dedicated Next.js frontend workspace.
- [x] Connect endpoint names and merchant wallet search to the existing catalog interface.
- [x] Build the landing page and interactive prism.
- [x] Build the searchable endpoint directory and details.
- [x] Verify the frontend against a local catalog and document deployment.
- [x] Review GoPlausible and x402scan merchant discovery and adopt lowercase h402 branding.
- [x] Add a wallet-centered merchant directory, sorting, and improved catalog navigation.
- [x] Add a Docs page for the catalog, route metadata, and verification flow.
- [x] Add a public MCP setup guide with client configuration, testnet funding, spending controls, examples, and a tool reference.
- [x] Redesign WalletConnect sign-in and the spending dashboard with a budget breakdown and endpoint allowlist.
- [x] Add funding from HashPack, with a deposit form and owner approval links from the MCP.
- [x] Verify the updated UI against the local catalog.
- [x] Publish the hosted Hedera testnet facilitator (@HimanshuM685).
- [x] Review the facilitator docs and check the live capability, health, and discovery endpoints.
- [x] Set both built-in supplier routes to the hosted facilitator’s 0.01 USDC minimum.
- [x] Verify a real testnet payment through the hosted facilitator: [/search settlement](https://hashscan.io/testnet/transaction/0.0.11722455%401796423061.384750657).
- [x] Show the hosted facilitator’s Bazaar merchants and endpoints in the public marketplace.
- [x] Open a dedicated profile from each merchant name and View endpoints button. Profiles show Bazaar branding when published, payout details, recent payments, and the merchant’s endpoints.
- [x] Add brief route and directory-view transitions with a reduced-motion fallback.

The production build and browser checks passed against a local catalog with three activated routes. The local run used a simulated facilitator and inference provider. Browser checks covered desktop and mobile layouts, search and filters, wallet copy, and the prism’s 2D fallback.

The updated directory was checked in desktop and narrow browser layouts. Wallet search and drill-down work against the local catalog. A 53-endpoint fixture verified pagination, sorting across catalog pages, and merchant counts. The public directory also reads the hosted Bazaar.

### Local merchant implementation plan

A seller can ask a terminal-capable MCP client to share one x402 API from their laptop. The API charges buyers itself through the facilitator on Hedera testnet. h402 hosts a stable public URL, passes requests and payment headers through, and lists the route only after a real test purchase settles. The seller runs the application and pays its compute costs. No external tunnel provider or router changes are required.

- [x] Persist one stable public URL per share, linked to the wallet-authenticated profile, and require browser approval.
- [x] Pair a first-party Node connector by fingerprint. Relay only one approved loopback POST path over outbound HTTPS. Check a separate read-only health path and expire stale connections.
- [x] Add MCP tools, owner controls, per-endpoint availability, merchant summaries and setup instructions.
- [x] Test disconnection, reconnection, pause, revocation and access boundaries locally.
- [x] Require the local API to be an x402 v2 endpoint: `exact` scheme, `hedera:testnet`, USDC `0.0.429274`, Bazaar metadata and a fee payer from the configured facilitator. Price and payee come from the API, not from the share.
- [x] Turn the relay into a pass-through. Forward `PAYMENT-SIGNATURE` to the laptop and return the API's status, `PAYMENT-REQUIRED`, `PAYMENT-RESPONSE` and JSON body. Rewrite the quoted resource URL to the public share URL. Keep one-time payment claims, rate limits and the verification-only test buyer.
- [x] Document the endpoint requirements in the MCP seller guide and the public MCP docs.
- [x] Test with a local `@market/merchant` API behind the connector and a simulated facilitator.
- [ ] Verify a paid laptop call through the deployed facilitator and a real wallet.

#### Seller flow

> My x402 API is running on port 8080. Share POST /export with GET /health as Laptop Tools, then publish it once I approve the device.

1. Build the API as an x402 v2 endpoint with `marketRoutes()` from `@market/merchant`, or with `@x402/express` and `@x402/hedera`. It must quote `exact` on `hedera:testnet` in USDC `0.0.429274`, settle through the facilitator at `https://hedera.007575.xyz`, publish Bazaar metadata with a safe example input, and serve a free GET health route. Its `payTo` receives every payment and groups listings into a merchant profile. The full checklist is in the [seller guide](apps/market/docs/merchant.md#requirements-for-a-local-endpoint).
2. Run the API on IPv4 loopback and connect the wallet-authenticated MCP. The agent calls `prepare_local_share` with a merchant name, port, paid path and health path. The draft reserves a stable URL under `/share/<id>`. Identical drafts reuse the same URL. No request is forwarded until the owner pairs a device.
3. With permission, the client starts the first-party [Node connector](apps/market/public/local-connector.mjs) on the seller's laptop. A chat-only client shows the download and command for the owner to run. Node.js 22+ is required.
4. The owner checks the route and health path under **Agent settings → Local endpoints**. Paste the fingerprint displayed by the local process and approve sharing for 24 hours. The MCP cannot pair or resume a device.
5. Once online, `publish_local_share` fetches the API's live 402 through the public URL. It requires the pinned terms, Bazaar metadata and a fee payer advertised by the configured facilitator. The market's test buyer then pays for the Bazaar example, and the API settles it through the facilitator. A plain JSON API, another network or another facilitator is rejected. After success the route appears on the merchant profile and in MCP search with the API's own price and payee. The default test purchase ceiling and facilitator minimum are both 0.01 USDC.
6. Stop the process or go offline to interrupt service. Restart the same command on the same laptop to reconnect. Use `pause_local_share` to keep it paused until the owner resumes. Revoke the device in settings to remove its access. Listings and past receipts remain visible. The website identifies each local endpoint and summarizes only the local endpoints for merchants with mixed hosting.

#### Relay and deployment

- **Hosting.** Deploy the market API and frontend from the same revision. Use one market process, PostgreSQL, wallet OAuth, a funded test buyer and the configured facilitator. Set a stable HTTPS `PUBLIC_URL` and preserve the public Host and forwarded protocol. The market must be able to reach its own public URL for verification. The schema applies on startup. No new daemon, wildcard DNS, inbound laptop port or third-party tunnel account is needed.
- **Device.** A random credential per share and target lives under `~/.h402` with private POSIX permissions. On Windows, restrict the user folder with OS permissions. PostgreSQL stores the SHA-256 fingerprint. The agent ID identifies the owner profile and cannot authorize a connector. Terms are fixed. A new route, price or payee needs a new share and test purchase.
- **Availability.** The connector polls outbound over HTTPS about every two seconds when idle and checks the approved GET health path about every ten seconds. A clean shutdown reports offline. A lost connection expires after 30 seconds. Marketplace pages with local listings refresh every 15 seconds while visible. Renew expired permission in owner settings. No automatic startup is installed.
- **Execution.** The local API verifies and settles payments through the facilitator, so revenue goes straight to its `payTo`. The relay decodes any `PAYMENT-SIGNATURE`, claims its Hedera transaction ID once, and forwards the JSON body and that header to one fixed POST path. It returns the API's status, JSON body, `PAYMENT-REQUIRED` and `PAYMENT-RESPONSE`, and rewrites the quoted resource URL to the public share URL. No other headers travel in either direction, and redirects are refused. Before listing, only the market test buyer can pay. The market can see request and response data.
- **Limits.** Up to ten shares per profile, 16 KiB requests, 64 KiB JSON responses, a 15-second local execution timeout and one outstanding job per share. Each share is limited to 30 forwarded requests (quotes and purchases) per one-minute window on the current process. Use safe, idempotent handlers. A disconnect, timeout or pause cannot undo work already dispatched. Keep private files and credentials out of reach of the handler. The health check cannot prove which program is listening on that port.
- **Before scaling.** The in-flight queue belongs to one process. Add a shared queue, per-seller rate limits and operational abuse controls before running multiple replicas or opening a large public rollout.

See the [seller guide](apps/market/docs/merchant.md) and [connector integration test](test/local-relay.test.ts). The local tests run a real `@market/merchant` x402 API behind the connector, with loopback HTTP, PostgreSQL and signed payment payloads against a simulated facilitator. A hosted testnet run is still pending.

### Run the marketplace frontend

Start the market with the testnet setup below, including `pnpm migrate`, then start Next.js from the repository root.

```bash
pnpm install --frozen-lockfile
MARKET_API_URL=http://127.0.0.1:4000 pnpm --filter @h402/frontend dev
```

Open `http://localhost:3000` for the landing page, `/marketplace` for the directory, or `/docs` for the public guide. The directory reads the [hosted Bazaar](https://hedera.007575.xyz/bazaar) alongside the market’s active `GET /listings` catalog. It merges matching endpoints by network, HTTP method, URL, and payout account. Bazaar-only routes are visible for discovery. A route needs h402 verification before the MCP can call it. Search by endpoint name, merchant name, payout account, or route, or switch to Merchants to browse by payout wallet.

### Name a merchant endpoint

Set `name` alongside `price` and `description` in a route passed to `marketRoutes()` from `@market/merchant`. The merchant sets its payout account with `payTo`.

```ts
marketRoutes({
  payTo: "0.0.1234",
  routes: {
    "POST /search": {
      name: "Knowledge Search",
      price: "$0.01",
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

Register the route with `pnpm merchant register <name> <baseUrl> 'POST /search'`, serve the printed challenge as `MARKET_CHALLENGE`, then run `pnpm merchant verify <merchant token>` to make the route callable through the MCP. The [merchant guide](apps/market/docs/merchant.md) covers the same steps over HTTP. The merchant package adds Bazaar discovery metadata, including the endpoint name and schema. Unnamed listings display a title derived from the route. Resubmit and verify a listing to pick up changed terms. [Hosted facilitator limits](#hosted-testnet-configuration)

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
 Claude Code / Cursor / Codex ──MCP (Streamable HTTP, OAuth)──► market (apps/market)
                                                         ├─ catalog: merchants, listings, challenge check, test purchase → active
                                                         ├─ signer: wallets (AES-256-GCM keys), policy, budget reservation, purchase IDs
                                                         ├─ REST /api/* for non-MCP agents
                                                         └─ outbox ──► HCS topic (listing.* / payment.settled / ledger.summary)
                     signer signs USDC transfer ──► merchant route (402 quote → paid retry)
 merchant routes use @market/merchant (x402 middleware + Bazaar metadata + /.well-known/market-challenge)
   ├─ apps/supplier       POST /search ($0.01), POST /extract ($0.01)
   └─ apps/report-agent   POST /report ($0.05): buys /search with the same account it earns into, writes a cited report
 facilitator (ours, https://hedera.007575.xyz) ── /verify /settle on Hedera, pays settlement fees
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

@HimanshuM685 owns the facilitator. The hosted testnet deployment is at [hedera.007575.xyz](https://hedera.007575.xyz/). It implements x402 v2 `exact`. The merchant’s middleware reads `/supported` and advertises the selected facilitator’s `extra.feePayer` in its 402 quote. The agent signs a Hedera `TransferTransaction` that debits its wallet by the quoted amount and credits the merchant’s `payTo` account. The merchant sends it to `/verify`, runs its handler, then sends the same payment to `/settle`. The facilitator co-signs and pays Hedera’s HBAR transaction fee. The payment itself moves directly from agent to merchant. [Overview](https://hedera.007575.xyz/docs) · [Payment flow](https://hedera.007575.xyz/docs/how-it-works) · [Merchant quickstart](https://hedera.007575.xyz/docs/quickstart-merchant)

### Hosted testnet configuration

Use `FACILITATOR_URL=https://hedera.007575.xyz` for the market and for merchants settling through this deployment. Use the root URL. The payment quote and payload carry the network. Derive the fee payer from `/supported` for that network. The live fee payer observed on December 5, 2026 was `0.0.11722455`. The hosted facilitator manages its own signing key and HBAR. h402 still needs its own operator account for wallet provisioning and USDC association, and the agent wallet needs testnet USDC to spend. [Network reference](https://hedera.007575.xyz/docs/network-reference) · [Testnet setup](https://hedera.007575.xyz/docs/quickstart-testnet)

| Item | Hosted facilitator contract and h402 implications |
|---|---|
| Network | Live `/supported` advertises `hedera:testnet`, x402 v2 `exact`, and `bazaar`. `/health` reported testnet `ok` and mainnet `not_configured`. `/assets` includes a mainnet asset table for reference. Use `/supported` to decide which networks can actually settle. |
| Assets | Testnet USDC is `0.0.429274`, with six decimals. Both payer and payee need USDC association. Native HBAR uses `0.0.0` and eight decimals in tinybars. Keep the first h402 integration pinned to testnet USDC. |
| Amount and fees | The documented floor is `10000` atomic USDC ($0.01) or `1000000` tinybars (0.01 HBAR). The signed transaction may authorize at most 2 HBAR in network fees. Its Hedera validity window can be at most 180 seconds. The facilitator’s operating floor is 5 HBAR. |
| Rate limits | The docs list 120 requests per minute per IP, 30 per payer, 120 per payee, and 1,200 overall. Back off on `429` or `503` using `Retry-After` when the merchant passes it through. The facilitator documents these as pre-submission refusals. |
| Settlement | Protocol failures can arrive as HTTP `200` with `isValid: false` or `success: false`. `settlement_pending` carries a submitted transaction ID. Reconcile the locally recorded transaction with the Hedera mirror before signing a replacement. |

[Supported kinds](https://hedera.007575.xyz/supported) · [Health](https://hedera.007575.xyz/health) · [Assets](https://hedera.007575.xyz/assets) · [Limits](https://hedera.007575.xyz/docs/limits) · [API reference](https://hedera.007575.xyz/docs/api-reference)

The built-in `/search` and `/extract` endpoints each cost $0.01, and `/report` costs $0.05 with a default $0.01 supplier budget. Activation test purchases are capped at $0.10 for the built-in routes and at `TEST_PURCHASE_MAX_USD` (default $0.01) for outside merchants. On upgrade, `bootstrap.ts verify` re-submits active built-in supplier listings still priced below $0.01 and verifies them at the new price. [Supplier prices](apps/supplier/src/index.ts) · [Report price and budget](apps/report-agent/src/index.ts) · [Deployment guide](DEPLOY.md)

### Bazaar, metadata, and settlement records

The facilitator can discover a merchant’s endpoint after its first settled payment or through `POST /discovery/register`. For upfront registration, send `payTo`, optional `network: "testnet"`, and public HTTPS endpoint URLs or `{ url, method }` entries for `GET` or `POST`. The guide documents a limit of 25 concrete endpoints per registration. The facilitator fetches a live 402 and checks which account and network it advertises. Route metadata supplies `serviceName`, `iconUrl`, `description`, `tags`, and MIME type. Use the Bazaar extension for request and response examples and schemas. A merchant can put its PNG logo at the route’s `iconUrl`. The facilitator groups merchants by payout account. h402 currently maps its route `name` to `serviceName` for the endpoint title. Directly reusing that value as a merchant display name needs an explicit mapping. [Bazaar guide](https://hedera.007575.xyz/docs/bazaar) · [Current h402 middleware](packages/merchant/src/index.ts)

| Endpoint | Use |
|---|---|
| `GET /discovery/resources?network=hedera:testnet&limit=20&offset=0` | Paginated verified endpoint records in `items`. Filter with `payTo` for a single merchant. The docs cap `limit` at 100. |
| `GET /discovery/search?query=report` | Keyword search over verified resources. Results are in `resources`. |
| `GET /api/bazaar?network=testnet` and `GET /api/bazaar/:payTo?network=testnet` | Merchant names, websites, icons, listings, and facilitator-specific settlement statistics. The human-facing pages live under `/bazaar`. |
| `GET /api/stats`, `GET /api/logs`, `/logs` | Aggregate and per-payment views. The API documents HashScan links and the facilitator’s HBAR fees. Keep settlement totals separate by asset. |
| `GET /api/registry` | Network-specific HCS-2 topic pointers. The documented registry publishes entries for verified endpoints and removes them with HCS-2 delete events. h402’s marketplace audit outbox is a separate feed. |

As of December 5, 2026 the public Bazaar lists 4 verified testnet endpoints, including h402's built-in routes. `/api/stats` reports 7 settled testnet payments (0.11 USDC, no failures) from 3 payers, and the [marketplace](https://h402.007575.xyz/marketplace) shows them live, split by h402's own accounts and outside payers. `/api/registry` still returns a null HCS-2 topic; h402's own audit topic is listed under Verification. [API reference](https://hedera.007575.xyz/docs/api-reference) · [HCS-2 registry docs](https://hedera.007575.xyz/docs/hcs-registry) · [Live registry response](https://hedera.007575.xyz/api/registry)

The hosted service is enough for the first integration. The facilitator’s separate self-hosting guide documents Node 22+, pnpm, an HBAR-funded fee payer, optional Postgres for Bazaar and logs, and optional WalletConnect on its `/test` page. h402’s Postgres remains required for its own profiles, catalog, keys, budgets, and receipts. The deployment guide on upstream `main` describes the existing Amnt Compose stack. Updating that stack is separate from using the hosted URL for the testnet smoke test. [Facilitator self-hosting](https://hedera.007575.xyz/docs/self-host) · [Existing h402 deploy guide](https://github.com/HimanshuM685/h402/blob/cad032b7539bba36eeb1a64835300de071072f71/DEPLOY.md)

## MCP

@notlevi911 owns the MCP and marketplace integration with Himanshu’s hosted facilitator. h402 exposes a remote Streamable HTTP MCP at `/mcp`. The public marketplace has no sign-in. The MCP and the owner-only settings page use wallet authentication.

The [hosted MCP setup guide](https://h402.007575.xyz/docs/mcp) uses `https://api.h402.007575.xyz/mcp` and links to [Agent settings](https://api.h402.007575.xyz/agent). The guide defaults to those public URLs. For a separate HTTPS deployment, set the frontend’s `PUBLIC_URL` or `DOMAIN` to use that deployment’s market origin.

### Try it without signing in

`https://api.h402.007575.xyz/mcp/public` is a read-only MCP with no sign-in: `search_services`, `discover_facilitator_services`, `get_h402_docs`, the docs resources and the `build_h402_endpoint` prompt. Payment and wallet tools are only on `/mcp`.

```bash
claude mcp add --transport http h402-public https://api.h402.007575.xyz/mcp/public
```

Judges and reviewers can ask for a 24-hour bearer token (operator runs `pnpm token:judge`). It has a $0.10 budget and h402's own endpoints pre-approved, and skips the HashPack sign-in. Wallet-linked owners get the same setup with **Quick start** on the Agent settings page.

### Connect from a harness and make a paid call

1. Add `https://api.<DOMAIN>/mcp` in an OAuth-capable MCP client. In the browser, connect a **Hedera testnet** account in HashPack through WalletConnect and sign the one-time h402 message. h402 verifies control of the selected account against Hedera’s testnet mirror. No Google sign-in or host email is required.
2. h402 creates or looks up the default agent by the verified Hedera account. Claude Code, Cursor, and other compatible clients receive separate access credentials. Reconnecting with the same account reopens the same agent, testnet spending wallet, budget, endpoint approvals, and receipts across chats and harnesses. The internal agent ID belongs to the h402 profile.
3. Run `wallet_status` to provision the spending wallet if needed. Send testnet USDC (`0.0.429274`) from HashPack or the [Circle faucet](https://faucet.circle.com/) to that address. The spending wallet has its own encrypted ECDSA key and a USDC association. Your HashPack key stays in HashPack.
4. Open `https://api.<DOMAIN>/agent`, set the total spending cap, and approve the marketplace endpoint version. Wallet-linked agents start with a zero budget and no approvals. You can revoke endpoint approvals or client access from the same page.
5. Ask the agent to find the endpoint and call it. `call_service` enforces the approved terms and the remaining budget before sending payment. It returns the result and the Hedera receipt. Keep the same idempotency key when retrying an uncertain purchase.

The plan allows one default agent per verified account in this release. The account-to-profile mapping is separate from the agent ID. Additional agents and wallet recovery are follow-up work. ERC-8004 registration is optional and can start with public merchant or service identity. A buyer can pay without publishing an on-chain agent profile. [HashPack WalletConnect](https://docs.hashpack.app/dapp-developers/walletconnect) · [MCP authorization](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization) · [ERC-8004](https://eips.ethereum.org/EIPS/eip-8004)

Use **Fund from HashPack** in Agent settings or ask your MCP client to request a deposit. The MCP returns a 15-minute link bound to the agent and wallet owner. Sign the exact transfer in HashPack. HBAR and eligible testnet fungible tokens can be deposited, and a new token may require a separate association approval. Only testnet USDC pays for h402 API calls. Deposits leave the existing spending cap in place.

### Tools and bundled documentation

| Feature | What the agent can do |
| --- | --- |
| `prepare_local_share`, `local_shares`, `publish_local_share`, `pause_local_share` | Draft, inspect, verify and pause a laptop-hosted x402 endpoint that settles through the facilitator. The wallet owner pairs and resumes devices in the browser. |
| `search_services` | Search verified APIs by endpoint, merchant name, or payout account and inspect price, payee, and input schema. |
| `discover_facilitator_services` | Search the facilitator’s live Bazaar for Hedera testnet USDC candidates. |
| `wallet_status` and `get_spending_policy` | Find the stable agent ID, receive funding instructions, check the budget and approvals, and get the owner settings link. |
| `request_wallet_funding` and `wallet_funding_status` | Request a deposit for the owner to approve in HashPack and check Hedera confirmation. |
| `call_service` and `recent_receipts` | Buy a call within the owner’s policy and read settled purchases from earlier conversations. |
| `get_h402_docs` | Read the bundled buyer, merchant, and Hedera facilitator guides from the MCP. |
| `build_h402_endpoint` | Load the merchant and facilitator guides together as a prompt for building and publishing an endpoint. |

The versioned markdown resources are `h402://docs/v1/buyer`, `h402://docs/v1/merchant`, and `h402://docs/v1/facilitator`. The [facilitator guide](apps/market/docs/facilitator.md) includes live quote checks, payment headers, `/verify`, `/settle`, `/supported`, Bazaar routes, sponsor fees, and HashScan and mirror node troubleshooting. It is bundled in the market service, so the agent can read it without opening the facilitator website.

### Deployment and security

- Run the market container behind HTTPS with `WALLETCONNECT_PROJECT_ID` set and allow the API origin (for example `https://api.<DOMAIN>`) in the WalletConnect project. The market applies the idempotent Postgres schema before serving requests. The migration script can also be run during rollout. The agent settings page is served by the market API. The public Next.js frontend stays separate and receives no signing secrets. [Deployment instructions](DEPLOY.md)
- The market serves OAuth discovery, dynamic client registration, and authorization code exchange with S256 PKCE. Wallet proofs and authorization codes are short-lived and single-use. The browser login and owner settings use separate HttpOnly cookies. The OAuth tokens are backed by hashed, revocable Postgres grants with rotating refresh tokens. Wallet-linked settings require owner browser authentication, so the agent’s MCP credential cannot raise its budget or add an approval.
- The signer retains the testnet spending keys with AES-256-GCM using the deployment’s `MASTER_KEY`. Store the key and managed database credentials securely and back up the key for recovery. For real funds, evaluate Hedera’s non-custodial [Agent Accounts](https://hedera.com/blog/introducing-hedera-agent-accounts/) as an alternative to the hosted signer, or isolate signer permissions and use a managed KMS. The current integration is testnet only.
- The signer checks the latest approved listing version, budget, and live quote, then checks the signed transfer before sending it. An already submitted transaction can still settle after revocation. Legacy operator-issued tokens remain available for the report agent and controlled demos under their existing budget policy.

### Integration milestones

- [x] Reuse the existing verified catalog and facilitator payment path.
- [x] Add Hedera wallet proof, persistent agent lookup, and revocable OAuth access per connection.
- [x] Add owner-controlled budgets and endpoint approvals, wallet status, receipts, and bundled facilitator and merchant documentation.
- [x] Expose the facilitator’s Bazaar as a read-only source of discovery candidates in MCP.
- [ ] Complete the live test from two different harnesses with a real HashPack testnet account, funded agent wallet, and active merchant. Confirm the same agent ID, remaining budget, and HashScan receipt after reconnecting.
- [x] Display Bazaar entries in the public directory with merchant metadata, payment options, and h402 MCP availability.
- [ ] Evaluate ERC-8004 for public merchant identity and Hedera Agent Accounts for delegated spending.

`EXTRA_FACILITATOR_URLS` extends the list of fee payers h402 trusts. Set `FACILITATOR_URL` on the merchant to choose where it verifies and settles. The current code has no automatic failover between facilitator URLs. [Fee-payer lookup](packages/shared/src/facilitators.ts) · [Merchant config](packages/merchant/src/index.ts)

## Setup

Deploy: follow [DEPLOY.md](DEPLOY.md). It takes 5 values in `.env`, one bootstrap script, host Nginx and `docker compose up`.

Local dev (no Docker): `pnpm install`, fill `.env` as in DEPLOY.md (set `DOMAIN` to your public dev domain or tunnel, because merchants are registered at `https://supplier.DOMAIN` and `https://report.DOMAIN`), then `pnpm bootstrap`, `pnpm market`, `pnpm supplier`, `pnpm report`, and `pnpm bootstrap verify`. `pnpm test` needs no `.env`; the DB tests run when `DATABASE_URL` is set.

Connect an agent with an operator-issued token (`pnpm token <name>`, or `pnpm token:judge` for a 24-hour $0.10 token):

```bash
claude mcp add --transport http h402 https://api.<DOMAIN>/mcp --header "Authorization: Bearer <token>"
codex mcp add h402 --url https://api.<DOMAIN>/mcp --bearer-token-env-var H402_TOKEN   # Codex may need its experimental remote MCP client enabled
```

Tools: `search_services(query, max_price?)`, `call_service(service_id, input, max_price, idempotency_key?)`, `wallet_status()`, plus funding, policy and receipt tools.

For buyers that don't use MCP, run `HEDERA_ID=0.0.x HEDERA_KEY=<ecdsa hex> pnpm buyer:example`. `scripts/buyer-example.ts` uses only the x402 packages and the Hiero SDK: it associates USDC if needed, checks the balance, pays the live `/search` for $0.01 and prints the HashScan link.

Deploy: `docker-compose.yml` runs market, supplier, report-agent and the frontend on one VM behind host Nginx (`deploy/nginx.sh`).

## Verification

```bash
pnpm test                       # policy, merchant settle-after-success; DB tests need DATABASE_URL; RUN_TESTNET=1 adds the 10-parallel wallet test
pnpm verify:hcs                 # reads the topic from the mirror; checks each payment.settled against its transaction; exits 1 on mismatch or gap
pnpm ledger --publish           # report-agent ledger, reconciled with the mirror, ledger hash posted to HCS
```

HCS topic: `HCS_TOPIC_ID` (TODO: fill in from the deployment's `.env`) · [HashScan topic](https://hashscan.io/testnet/topic/HCS_TOPIC_ID) · live JSON: [`GET /audit`](https://api.h402.007575.xyz/audit)

Example settlements through the hosted facilitator (fee payer `0.0.11722455`):

- `/report`, 0.05 USDC: [0.0.11722455@1796420589.895249178](https://hashscan.io/testnet/transaction/0.0.11722455%401796420589.895249178)
- `/search`, 0.01 USDC: [0.0.11722455@1796423061.384750657](https://hashscan.io/testnet/transaction/0.0.11722455%401796423061.384750657)
- `/extract`, 0.01 USDC: [0.0.11722455@1796420575.536834634](https://hashscan.io/testnet/transaction/0.0.11722455%401796420575.536834634)
- `/search` bought by the report agent with its earnings: [0.0.11722455@1796420594.346157792](https://hashscan.io/testnet/transaction/0.0.11722455%401796420594.346157792)
- All settlements: [facilitator logs](https://hedera.007575.xyz/logs) and the Live activity panel on [/marketplace](https://h402.007575.xyz/marketplace)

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
- x402 packages (Apache-2.0), Hiero SDK (Apache-2.0), MCP TypeScript SDK (MIT), Express, postgres.js, Ajv, zod.
- `apps/supplier/corpus.json`: chunks of public x402 specs (x402-foundation/x402) and docs.hedera.com pages, fetched by `scripts/build-corpus.ts`.

## AI use

- **Building h402.** Most code, tests and docs were written with AI coding agents (mainly Claude Code) under human direction. The team chose the architecture, the pinned protocol values and the accounts, reviewed the changes and ran the testnet payments. AI-assisted code review was run before submission, and its findings were fixed in separate commits.
- **Inside h402.** The report agent writes its answer and `/extract` summarises pages with LLMs through OpenRouter (`LLM_MODEL`). `/search` is plain keyword search, with no LLM.
- **Using h402.** The product is made for AI agents: they find, pay for and call APIs through the MCP. Merchant-written names and descriptions are untrusted text to those agents.
- `docs/plans/` holds the planning drafts used to steer the agents.

## Team

- Himanshu Malik ([@HimanshuM685](https://github.com/HimanshuM685)): hosted Hedera x402 facilitator, settlement, HCS audit trail, deployment.
- [@notlevi911](https://github.com/notlevi911): MCP, wallet sign-in, marketplace frontend and Bazaar integration.

## License

[MIT](LICENSE)

## Limits

- HCS records what the marketplace reported and when. HashScan shows the payment independently. A marketplace that leaves events out cannot be proven wrong by HCS alone.
- Settling only after a 2xx means the buyer pays only for delivered responses. It does not prove the response was good.
- The current demo stores custodial keys encrypted in Postgres with a master key from the environment. The hosted design calls for managed KMS and an isolated signer.
- The MCP uses wallet-based OAuth for users and supports operator-issued bearer tokens for controlled demos.
- Everything runs on testnet.
