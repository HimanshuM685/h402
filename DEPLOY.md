# Deploy h402

**What this is:** how to run your own h402, from an empty VM to verified listings.
**Who it is for:** operators. To only use h402, see [docs/buying.md](docs/buying.md) or [docs/selling.md](docs/selling.md).

Everything runs on one VM with Docker Compose, Nginx and certbot. The database is Neon (Postgres). The facilitator is the hosted one: https://hedera.007575.xyz.

## What runs where

| URL | Container | Host port (`.env`, default) |
|---|---|---|
| `https://DOMAIN` | `web`: the public site | `WEB_PORT`, 4433 |
| `https://api.DOMAIN` | `market`: catalog API, `/mcp`, merchant API | `MARKET_PORT`, 4400 |
| `https://supplier.DOMAIN` | `supplier`: paid `/search`, `/extract` | `SUPPLIER_PORT`, 4421 |
| `https://report.DOMAIN` | `report-agent`: paid `/report` | `REPORT_PORT`, 4422 |
| `https://quote.DOMAIN` | `quote-agent`: paid `/quote` (Uniswap quotes) | `QUOTE_PORT`, 4423 |
| `https://pack.DOMAIN` | `pack-agent`: paid `/brief`, `/spec`, `/audit` | `PACK_PORT`, 4424 |

Ports bind to localhost only. Nginx serves them on the subdomains.

## Before you start

You need:

- A Linux VM with Docker, Nginx and certbot. Missing Nginx or certbot: `sudo apt-get install -y nginx certbot python3-certbot-nginx`.
- A domain you control.
- A Hedera testnet account and its ECDSA private key, from [portal.hedera.com](https://portal.hedera.com).
- A Neon connection string.
- An OpenRouter API key (for the LLM routes).
- Optional: a WalletConnect project ID (HashPack sign-in), a Uniswap API key (quote agent).

If `docker compose` says `unknown flag`, your Docker is older: type `docker-compose` wherever this guide says `docker compose`.

## Setup

### 1. Point DNS at the VM

Add A records for `DOMAIN` and `*.DOMAIN` (or each of `api.`, `supplier.`, `report.`, `quote.`, `pack.`) to the VM's IP.

### 2. Fill `.env`

On the VM:

```bash
git clone https://github.com/HimanshuM685/h402.git h402 && cd h402
```

```bash
cp .env.example .env
```

Edit `.env` and fill five values: `DOMAIN`, `OPERATOR_ID`, `OPERATOR_KEY`, `DATABASE_URL`, `OPENROUTER_API_KEY`. Bootstrap writes everything else.

Optional, same file:

- `WALLETCONNECT_PROJECT_ID`: turns on HashPack sign-in for the MCP. Allow `https://api.DOMAIN` in the WalletConnect project's origins.
- `UNISWAP_API_KEY` (from [hub.uniswap.org](https://hub.uniswap.org)): needed by the quote agent. Without it `/quote` answers 503, nobody is charged, and the quote listing cannot be verified.

### 3. Bootstrap

```bash
docker compose run --rm market npx tsx scripts/bootstrap.ts
```

It creates the Hedera accounts (supplier, report, quote, test buyer), the database schema, the HCS topic, the report agent's wallet and the merchant registrations, and writes them into `.env`. Safe to re-run: it reuses what exists.

**Back up `.env` now.** Its `MASTER_KEY` decrypts every agent wallet key. Lose it and those wallets are lost.

### 4. Fund two accounts

Bootstrap prints two account IDs. Send testnet USDC to both at [faucet.circle.com](https://faucet.circle.com) (pick Hedera Testnet):

- `TESTBUYER`: pays for activation test purchases.
- `REPORT`: the report agent buys its inputs with it.

### 5. Install the Nginx site and certificates

```bash
sudo ./deploy/nginx.sh you@email.com
```

It installs the site for all five hosts and gets TLS certificates. Safe to re-run, for example after changing a port.

### 6. Start everything

```bash
docker compose up -d --build
```

### 7. Verify the built-in routes

```bash
docker compose run --rm market npx tsx scripts/bootstrap.ts verify
```

It test-buys each built-in route. Every line must say `active`. The quote route only passes once `UNISWAP_API_KEY` is set.

### 8. Check it

```bash
curl https://api.$DOMAIN/listings
```

You should see `/search`, `/extract`, `/report` and `/quote` with `verified: true`. Bazaar imports show up too, as `verified: false`. Or open `https://DOMAIN`.

## Connect an agent to your deployment

With `WALLETCONNECT_PROJECT_ID` set:

1. Add `https://api.DOMAIN/mcp` as a remote HTTP MCP in your client.
2. Approve the browser sign-in with a testnet HashPack account.
3. Run `wallet_status`, then fund the spending wallet it prints with testnet USDC.
4. Open `https://api.DOMAIN/agent` to set a budget and manage connections.

Without OAuth (demos, CI), issue a bearer token:

```bash
docker compose run --rm market npx tsx scripts/issue-token.ts my-agent
```

```bash
claude mcp add --transport http h402 https://api.DOMAIN/mcp --header "Authorization: Bearer h402_..."
```

For a judge or reviewer, a 24-hour token with a $0.10 budget (it prints the `claude mcp add` command):

```bash
docker compose run --rm market npx tsx scripts/issue-judge-token.ts judge-1
```

The read-only MCP at `https://api.DOMAIN/mcp/public` needs no token. The public setup guide is at `https://DOMAIN/docs/mcp`.

## Who sees which secrets

Only `market` reads the whole `.env`. `supplier`, `report-agent`, `pack-agent` and `quote-agent` get an explicit `environment:` list in `docker-compose.yml`, so they never see `OPERATOR_KEY`, `MASTER_KEY` or the test buyer key. Only `quote-agent` gets `UNISWAP_API_KEY`. The `web` container gets no secrets.

If you add a setting one of them reads, add it to that service's list too, then run `docker compose up -d`.

## Upgrade

Keep the existing `.env` and its `MASTER_KEY`. Pull the new code, then:

```bash
docker compose build market
```

```bash
docker compose run --rm market npx tsx scripts/migrate.ts
```

```bash
docker compose up -d
```

```bash
docker compose run --rm market npx tsx scripts/bootstrap.ts verify
```

The schema update is additive. The market also applies it at start-up. The last command re-verifies built-in listings that still show old prices.

Test-purchase limits: `TEST_PURCHASE_MAX_USD` (default 1) caps one activation test purchase; `TEST_PURCHASE_DAILY_CAP_USD` (default 2) caps the daily total for outside merchants. Built-in routes always allow at least $0.10. If an old bootstrap wrote either value into `.env`, delete those lines to use the defaults.

### From the old Caddy setup (`deploy/docker-compose.yml`)

That setup ran its own facilitator and Caddy on ports 80 and 443. Keep `.env`: it holds `MASTER_KEY` and the account keys.

1. Before pulling, stop the old stack while its compose file still exists:
   ```bash
   docker compose -f deploy/docker-compose.yml --env-file .env down
   ```
2. Pull the new code.
3. Edit `.env`: add `DOMAIN`. Delete `FACILITATOR_URL` if it is `http://facilitator:3000`. Delete `LLM_MODEL` if it names a retired model. `MARKET_HOST`, `SUPPLIER_HOST`, `REPORT_HOST`, `FACILITATOR_HOST`, `FEEPAYER_*` and `BUYER_*` are no longer used.
4. Point DNS (step 1 of Setup).
5. Run Setup steps 3, 5, 6 and 7. Bootstrap reuses the existing accounts, topic and report agent token.

## Day to day

Load `.env` into your shell first:

```bash
set -a; . ./.env; set +a
```

| Task | Command |
|---|---|
| Follow logs | `docker compose logs -f market` (or `supplier`, `report-agent`, `pack-agent`, `quote-agent`, `web`) |
| One paid call with a HashScan link | `docker compose run --rm market npx tsx scripts/pay-once.ts https://supplier.$DOMAIN/search` |
| Check HCS against the mirror node | `docker compose run --rm market npx tsx scripts/verify-hcs.ts` |
| Report agent ledger | `docker compose run --rm -v "$PWD:/out" market npx tsx scripts/ledger.ts --out /out/ledger.json` |

The ledger and **Agent settings → Agent earnings** both use `HBAR_USD` (assumed 0.2 if unset) and `OWN_ACCOUNTS` from `.env`.

## Local development (no Docker)

```bash
pnpm install
```

Fill `.env` as in step 2. `DOMAIN` must be a public domain or tunnel: built-in merchants register at `https://supplier.DOMAIN` (and `report.`, `quote.`), and the market only accepts public HTTPS merchants. Then run each in its own terminal:

```bash
pnpm bootstrap
```

```bash
pnpm market
```

```bash
pnpm supplier
```

```bash
pnpm report
```

```bash
pnpm quote
```

```bash
pnpm pack-agent
```

```bash
pnpm bootstrap verify
```

`pnpm test` needs no `.env`. Database tests run only when `DATABASE_URL` is set.

## The frontend on its own

Compose already runs it as `web`. To run it separately, start the market first, then from the repository root:

```bash
MARKET_API_URL=http://127.0.0.1:4000 pnpm --filter @h402/frontend dev
```

Open `http://localhost:3000`. `/marketplace` reads the market's `GET /listings` and the [hosted Bazaar](https://hedera.007575.xyz/bazaar), merging entries with the same network, method, URL and payout account.

To host it elsewhere: a Next.js host with server rendering, project root `apps/h402-frontend`, the pnpm workspace and root lockfile available, and `MARKET_API_URL` set to the market's URL (read on the server). Set `PUBLIC_URL` to the market's HTTPS origin, or `DOMAIN` to the site domain, so the MCP guide shows the right URLs.

```bash
pnpm --filter @h402/frontend build
```

```bash
MARKET_API_URL=https://your-market-host pnpm --filter @h402/frontend start
```

## If something fails

| You see | Fix |
|---|---|
| certbot fails | DNS does not point at this VM yet, or ports 80/443 are closed in the cloud firewall. On a re-run the script restores the previous site, so TLS keeps working. |
| `verify`: `challenge not found` | Run `docker compose up -d` again. The agents read their challenge from `.env` at start. |
| `verify`: `test purchase failed` / `INSUFFICIENT_TOKEN_BALANCE` | Fund TESTBUYER (and REPORT) at the faucet. |
| `verify`: `invalid_exact_hedera_payload_preflight_failed` | TESTBUYER has 0 USDC. Fund it. |
| `verify` fails for `/quote` | Set `UNISWAP_API_KEY`, run `docker compose up -d`, verify again. |
| `relation "wallet_funding_requests" does not exist` | Run `docker compose exec -T market npx tsx scripts/migrate.ts`, wait for `schema applied`, retry. |
| `bad_fee_payer`, or the facilitator times out | Check `curl https://hedera.007575.xyz/supported`. To use another facilitator, set `FACILITATOR_URL` in `.env`. |
| `bind: address already in use` | Set a free port in `.env` (e.g. `MARKET_PORT=4500`), then `sudo ./deploy/nginx.sh you@email.com` and `docker compose up -d`. |
| A container restarts in a loop | Read `docker compose logs <service>`. Usually an empty or wrong value in `.env`. |
| `Cannot find module '/app/scripts/ens-….ts'` | The image is older than the script. `git pull && docker compose up -d --build`. |
| Agent page: "Linked to an onchain agent registry" is red | Run `scripts/ens-setup.ts --registry` after the market serves `/ens/agents/<label>.json`. |
| `ens-set-status` fails with insufficient funds | The agent's EVM alias pays its own gas. Send it about 0.01 Sepolia ETH. |
| Neon compute hours climb while idle | h402 does not poll, so Neon suspends 5 minutes after the last request. Something outside is calling `api.DOMAIN` (uptime monitors, bots). Also cap the compute at 0.25 CU in Neon. |

## ENS agent names

Optional. Gives the built-in agents (report, supplier, quote) names under your own parent name on Sepolia, and lets the market name every newly verified merchant. Sepolia only: test ETH and MockUSDC. How merchants then claim and verify their names: [docs/ens-names.md](docs/ens-names.md).

The server has no `pnpm`. There, run each script as `docker compose run --rm market npx tsx scripts/<name>.ts`. On a laptop with `.env`, `pnpm ens:<name>` does the same.

1. **Get Sepolia ETH** for: the operator wallet (about 0.05 ETH), and the report, supplier and quote EVM aliases (about 0.01 ETH each). An alias is the `evm_address` of `REPORT_ID` / `SUPPLIER_ID` / `QUOTE_ID` on the mirror node. Aliases pay gas for their own status updates.
2. **Set `.env`:** `ENS_PARENT_NAME` (e.g. `myagents.eth`), `ENS_OPERATOR_KEY` (a fresh Sepolia wallet's key), optionally `SEPOLIA_RPC_URL`.
3. **Register the parent name.** It mints the MockUSDC fee, commits, waits about a minute and registers. Safe to re-run.
   ```bash
   docker compose run --rm market npx tsx scripts/ens-register.ts
   ```
4. **Rebuild** so the market picks up the keys:
   ```bash
   docker compose up -d --build
   ```
5. **Check the data records round-trip** (once):
   ```bash
   docker compose run --rm market npx tsx scripts/ens-spike.ts <parent>
   ```
6. **Publish the built-in names**, records, access grants and consent:
   ```bash
   docker compose run --rm market npx tsx scripts/ens-setup.ts
   ```
7. **Link the ERC-8004 registry** (after the market is deployed):
   ```bash
   docker compose run --rm market npx tsx scripts/ens-setup.ts --registry
   ```

Every step is idempotent and prints each Sepolia transaction hash. Check:

```bash
curl -s "https://api.DOMAIN/ens/agent?name=report.<parent>"
```

You want `"verified": true` and every check `true`. Or open `https://DOMAIN/agents/report.<parent>`: all checks green.

Other ENS tasks:

| Task | Script |
|---|---|
| Name another verified listing now (skips the daily cap wait) | `scripts/ens-spawn.ts <listingId>` |
| Pause or resume a built-in agent (signed by its own alias) | `scripts/ens-set-status.ts <report\|supplier\|quote> <paused\|active>` |
| Show the agent key cannot edit `agent-context` | `scripts/ens-set-status.ts report --try-context` |
| Retire names made for laptop shares before they were excluded | `scripts/ens-retire-local.ts` (lists), then `--apply`. Run it while the market is not creating names. |

The ERC-8004 registration file is at `/ens/agents/<label>.json`; `/agents/<account>` on the API is the separate HCS-14 identity record. If ENS redeploys its Sepolia contracts, set `ENS_UNIVERSAL_RESOLVER`, `ENS_RESOLVER_FACTORY`, `ENS_RESOLVER_IMPL`, `ENS_USER_REGISTRY_IMPL`, `ENS_ETH_REGISTRAR` and `ENS_PAYMENT_TOKEN` from docs.ens.domains/ens-deployments.
