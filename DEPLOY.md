# Deploy

This runs on one VM that already has Nginx and certbot, using Docker Compose. The database is Neon. The facilitator is ours: https://hedera.007575.xyz.

| URL | Container (port bound to localhost) |
|---|---|
| `https://DOMAIN` | `web`: frontend (`WEB_PORT`, default 4433) |
| `https://api.DOMAIN` | `market`: catalog API, `/mcp`, merchant API (`MARKET_PORT`, default 4400) |
| `https://supplier.DOMAIN` | `supplier`: paid `/search`, `/extract` (`SUPPLIER_PORT`, default 4421) |
| `https://report.DOMAIN` | `report-agent`: paid `/report` (`REPORT_PORT`, default 4422) |
| `https://quote.DOMAIN` | `quote-agent`: paid `/quote`, Uniswap swap quotes (`QUOTE_PORT`, default 4423) |

## 1. DNS

Point `DOMAIN` and `*.DOMAIN` (or `api.`, `supplier.`, `report.`, `quote.`) at the VM with A records.

## 2. `.env`

```bash
git clone <repo> h402 && cd h402
cp .env.example .env    # fill the 5 values: DOMAIN, OPERATOR_ID, OPERATOR_KEY, DATABASE_URL, OPENROUTER_API_KEY
```

The bootstrap step writes everything else into `.env`. Back up `.env` afterwards: its `MASTER_KEY` decrypts the agents' wallet keys.

Only `market` reads the whole `.env`. `supplier`, `report-agent` and `quote-agent` get an explicit `environment:` list in `docker-compose.yml`, so they never see `OPERATOR_KEY`, `MASTER_KEY` or the test buyer key. Only `quote-agent` gets `UNISWAP_API_KEY` (from https://hub.uniswap.org); without it `POST /quote` answers 503 and nobody is charged, so its listing cannot be verified until the key is set. If you add a setting one of them reads, add it to that list too, then run `docker compose up -d`.

## 3. Run

If `docker compose` says `unknown flag`, your Docker is older: use `docker-compose` wherever this guide says `docker compose`.

```bash
docker compose run --rm market npx tsx scripts/bootstrap.ts          # accounts, DB schema, HCS topic, merchants
```

Fund the two accounts it prints with testnet USDC at https://faucet.circle.com (Hedera Testnet), then:

```bash
sudo ./deploy/nginx.sh you@email.com                                 # Nginx site + certificates for the 5 hosts
docker compose up -d --build
docker compose run --rm market npx tsx scripts/bootstrap.ts verify   # test-buys each route; all must say "active"
```

Check with `curl https://api.$DOMAIN/listings`, which should include the 3 built-in routes (`/search`, `/extract`, `/report`) as `verified: true`, or open `https://DOMAIN`. Endpoints imported from the facilitator's Bazaar also show up there, as `verified: false`.

## 4. Connect an agent

Set `WALLETCONNECT_PROJECT_ID` in the market's `.env` to enable wallet sign-in. Allow `https://api.DOMAIN` in the project's WalletConnect origin settings. If the stack is already running, use the upgrade steps below to apply the schema and recreate the containers with the new configuration.

Add `https://api.DOMAIN/mcp` as a remote HTTP MCP URL in your client. Open the browser authorization flow, pair a testnet HashPack account, and approve the sign-in message. Run `wallet_status` to get the spending wallet address and fund it with testnet USDC. Visit `https://api.DOMAIN/agent` to set a budget, approve an endpoint, and manage connections. Run `get_h402_docs` with topic `facilitator` to read the bundled Hedera x402 and HashScan guide.

The [hosted setup guide](https://h402.007575.xyz/docs/mcp) uses [the public h402 MCP](https://api.h402.007575.xyz/mcp). Docker Compose passes the public API configuration to the frontend. For a separate frontend deployment, set `PUBLIC_URL` to the market API's HTTPS origin or set `DOMAIN` to the site domain.

For controlled demos or clients using a preconfigured credential, the original operator-issued token is still available:

```bash
docker compose run --rm market npx tsx scripts/issue-token.ts my-agent    # -> {"token":"h402_..."}
claude mcp add --transport http h402 https://api.DOMAIN/mcp --header "Authorization: Bearer h402_..."
```

For a judge or reviewer, issue a 24-hour token with a $0.10 budget (the budget is its only spending limit: endpoint approvals apply to wallet-owner agents only). It prints the `claude mcp add` command:

```bash
docker compose run --rm market npx tsx scripts/issue-judge-token.ts judge-1
```

The read-only MCP at `https://api.DOMAIN/mcp/public` needs no token.

In the agent, run `wallet_status`. It shows the agent's own account; fund it from the faucet, then use `search_services` and `call_service`.

## Upgrade an existing deployment

Keep the existing `.env` and its `MASTER_KEY`. Pull fast-forward updates from the deployment branch or check out the release commit, then run:

```bash
docker compose build market
docker compose run --rm market npx tsx scripts/migrate.ts
docker compose up -d
docker compose run --rm market npx tsx scripts/bootstrap.ts verify
```

The services share the built image. The additive schema update installs wallet funding requests. The market also applies the same schema against its configured database before opening its HTTP port. The final command re-verifies built-in supplier listings that still show the previous prices. Keep the activation buyer funded with testnet USDC. `TEST_PURCHASE_MAX_USD` (default `1`) caps one activation test purchase, and `TEST_PURCHASE_DAILY_CAP_USD` (default `2`) caps the total for outside merchants per 24 hours. Built-in `supplier.DOMAIN` and `report.DOMAIN` routes always allow at least $0.10. If an earlier bootstrap wrote `TEST_PURCHASE_MAX_USD` or `TEST_PURCHASE_DAILY_CAP_USD` into `.env`, remove those lines to use the defaults.

### From the earlier Caddy setup (`deploy/docker-compose.yml`)

That setup ran its own facilitator and Caddy on ports 80 and 443. Its `.env` has no `DOMAIN` or merchant tokens. Keep `.env` (it holds `MASTER_KEY` and the account keys), then follow these steps in order:

1. Before pulling, stop the old stack while its compose file still exists:
   ```bash
   docker compose -f deploy/docker-compose.yml --env-file .env down
   ```
2. Pull the new code.
3. Edit `.env`: add `DOMAIN`, and delete `FACILITATOR_URL` if it is `http://facilitator:3000` (that service is gone). Delete `LLM_MODEL` if it names a retired model. `MARKET_HOST`, `SUPPLIER_HOST`, `REPORT_HOST`, `FACILITATOR_HOST`, `FEEPAYER_*` and `BUYER_*` are no longer used.
4. Point DNS for `DOMAIN`, `api.`, `supplier.` and `report.` at the VM (step 1 above). Install Nginx and certbot if the VM does not have them: `sudo apt-get install -y nginx certbot python3-certbot-nginx`.
5. Run the full setup instead of the upgrade commands. Bootstrap reuses the existing accounts, topic and report agent token, and registers the merchants at the new hostnames:
   ```bash
   docker compose build market
   docker compose run --rm market npx tsx scripts/bootstrap.ts
   sudo ./deploy/nginx.sh you@email.com
   docker compose up -d
   docker compose run --rm market npx tsx scripts/bootstrap.ts verify
   ```

## Day to day

```bash
set -a; . ./.env; set +a                       # puts $DOMAIN etc. in this shell
docker compose logs -f market                  # or supplier, report-agent, web
docker compose run --rm market npx tsx scripts/pay-once.ts https://supplier.$DOMAIN/search   # one paid call, HashScan link
docker compose run --rm market npx tsx scripts/verify-hcs.ts                                 # HCS vs mirror check
docker compose run --rm -v "$PWD:/out" market npx tsx scripts/ledger.ts --out /out/ledger.json   # report agent ledger
```

The ledger and **Agent settings → Agent earnings** use the same `HBAR_USD` (fee conversion, assumed 0.2 if unset) and `OWN_ACCOUNTS` (extra team accounts) from `.env`.

## Local development (no Docker)

```bash
pnpm install
```

Fill `.env` as in step 2. Set `DOMAIN` to a public dev domain or tunnel, because the built-in merchants are registered at `https://supplier.DOMAIN` and `https://report.DOMAIN` and the market only accepts public HTTPS merchants. Then run each in its own terminal:

```bash
pnpm bootstrap
pnpm market
pnpm supplier
pnpm report
pnpm bootstrap verify
```

`pnpm test` needs no `.env`. The DB tests run only when `DATABASE_URL` is set.

## The frontend

`docker compose` already runs it as `web`. To run it on its own, start the market first (above), then from the repository root:

```bash
pnpm install --frozen-lockfile
MARKET_API_URL=http://127.0.0.1:4000 pnpm --filter @h402/frontend dev
```

Open `http://localhost:3000` for the landing page, `/marketplace` for the directory, or `/docs` for the public guide. The directory reads the [hosted Bazaar](https://hedera.007575.xyz/bazaar) as well as the market's `GET /listings`, and merges entries with the same network, method, URL and payout account.

To deploy it elsewhere, use a host that supports Next.js server rendering. Set the project root to `apps/h402-frontend`, keep the pnpm workspace and root lockfile available to the host, and set `MARKET_API_URL` to the market's reachable URL. The variable is read on the server; the frontend needs nothing else from the market. Set `PUBLIC_URL` to the market API's HTTPS origin, or `DOMAIN` to the site domain, so the MCP guide shows the right URLs.

```bash
pnpm --filter @h402/frontend build
MARKET_API_URL=https://your-market-host pnpm --filter @h402/frontend start
```

## If something fails

| Symptom | Fix |
|---|---|
| certbot fails | The DNS records don't point at this VM yet, or ports 80/443 are closed in the cloud firewall. On a re-run, the script restores the previous h402 site so TLS keeps working. |
| `verify`: `challenge not found` | Run `docker compose up -d` again. The supplier, report and quote agents read their challenge from `.env` at start. |
| `relation "wallet_funding_requests" does not exist` | From the deployed checkout, run `docker compose exec -T market npx tsx scripts/migrate.ts` against the market's configured database. Retry the funding request after the command prints `schema applied`. |
| `verify`: `test purchase failed` / `INSUFFICIENT_TOKEN_BALANCE` | Fund TESTBUYER (and REPORT) at the faucet. |
| `bad_fee_payer` or the facilitator times out | Check `curl https://hedera.007575.xyz/supported`. To use another facilitator, set `FACILITATOR_URL=` in `.env`. |
| `verify`: `invalid_exact_hedera_payload_preflight_failed` | TESTBUYER has 0 USDC. Fund it at the faucet. |
| `bind: address already in use` | Another program uses that port. Set a free one in `.env` (e.g. `MARKET_PORT=4500`), then `sudo ./deploy/nginx.sh you@email.com` and `docker compose up -d`. |
| A container restarts in a loop | Check `docker compose logs <service>`. The usual cause is an empty or wrong value in `.env`. |
| `Cannot find module '/app/scripts/ens-….ts'` | The image predates the script. Run `git pull && docker-compose up -d --build`, then retry. |
| Agent page: "Linked to an onchain agent registry" is red | Run `scripts/ens-setup.ts --registry` after the market serves `/ens/agents/<label>.json`. |
| `ens-set-status` fails with insufficient funds | The agent's EVM alias pays its own gas. Send it about 0.01 Sepolia ETH. |
| Neon compute hours climb while nobody uses the site | Nothing in h402 polls the database while idle, so Neon suspends it 5 minutes after the last request. Something outside is sending requests: check for uptime monitors or bots hitting `api.DOMAIN`. Also set the compute's max size to 0.25 CU in the Neon console. |

## ENS agent names

Optional. Publishes the report and supplier agents under an ENS parent name on Sepolia (see README, "ENS agent names"). Sepolia only: test ETH and MockUSDC, no real funds.

1. Get Sepolia ETH for three addresses: the operator wallet (about 0.05 ETH), and the report and supplier EVM aliases (0.01 and 0.005 ETH). The aliases are the `evm_address` of `REPORT_ID` and `SUPPLIER_ID` on the mirror node, and they pay gas for their own status updates.
2. Set `ENS_PARENT_NAME` (e.g. `myagents.eth`), `ENS_OPERATOR_KEY` (a fresh Sepolia wallet's private key) and optionally `SEPOLIA_RPC_URL` in `.env`, then run `pnpm ens:register` (or `docker-compose run --rm market npx tsx scripts/ens-register.ts`). It mints the MockUSDC fee for free, approves it, commits, waits about a minute and registers. Re-running it is safe.
3. Rebuild (`docker-compose up -d --build`). The market creates the `ens_names` table at start-up.
4. Publish (no extra tools: the scripts call the ENSv2 contracts directly):

```bash
docker-compose run --rm market npx tsx scripts/ens-spike.ts <parent>        # once: data records round-trip
docker-compose run --rm market npx tsx scripts/ens-setup.ts                 # names, records, EAC grants, consent
docker-compose run --rm market npx tsx scripts/ens-setup.ts --registry      # ERC-8004 entry + ENSIP-25 record (after deploy)
docker-compose run --rm market npx tsx scripts/ens-spawn.ts <listingId>     # a name for another verified listing
docker-compose run --rm market npx tsx scripts/ens-set-status.ts report paused         # the agent's own EAC-limited write
docker-compose run --rm market npx tsx scripts/ens-set-status.ts report --try-context  # shows the same key cannot edit agent-context
```

The server has no `pnpm`, so run scripts there with `docker-compose run --rm market npx tsx scripts/<name>.ts`. On a laptop with `.env`, `pnpm ens:register`, `ens:setup`, `ens:spawn`, `ens:status`, `ens:retire-local` and `ens:spike` do the same.

After upgrading a deployment that named payees before local shares were excluded, run `scripts/ens-retire-local.ts` once. It lists names whose payee has no always-on listing; add `--apply` to pause them on chain and retire them. It signs with `ENS_OPERATOR_KEY`, so run it when the market is not creating names.

Every step is idempotent and prints each Sepolia transaction hash. Then check:

```bash
curl -s https://api.DOMAIN/ens/agent?name=report.<parent>     # "verified": true, all checks true
curl -s https://api.DOMAIN/ens/agents/report.json | head -c 300  # ERC-8004 registration file
```

Or open `https://DOMAIN/agents/report.<parent>`, where every check should be green. The registration file is under `/ens/agents/` because `/agents/<account>` on the API is the HCS-14 identity record. If ENS redeploys its Sepolia contracts, set `ENS_UNIVERSAL_RESOLVER`, `ENS_RESOLVER_FACTORY`, `ENS_RESOLVER_IMPL`, `ENS_USER_REGISTRY_IMPL`, `ENS_ETH_REGISTRAR` and `ENS_PAYMENT_TOKEN` from docs.ens.domains/ens-deployments.

