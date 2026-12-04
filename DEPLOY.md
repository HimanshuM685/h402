# Deploy

This runs on one VM that already has Nginx and certbot, using Docker Compose. The database is Neon. The facilitator is ours: https://hedera.007575.xyz.

| URL | Container (port bound to localhost) |
|---|---|
| `https://DOMAIN` | `web`: frontend (:3000) |
| `https://api.DOMAIN` | `market`: catalog API, `/mcp`, merchant API (:4000) |
| `https://supplier.DOMAIN` | `supplier`: paid `/search`, `/extract` (:4021) |
| `https://report.DOMAIN` | `report-agent`: paid `/report` (:4022) |

## 1. DNS

Point `DOMAIN` and `*.DOMAIN` (or `api.`, `supplier.`, `report.`) at the VM with A records.

## 2. `.env`

```bash
git clone <repo> h402 && cd h402
cp .env.example .env    # fill the 5 values: DOMAIN, OPERATOR_ID, OPERATOR_KEY, DATABASE_URL, OPENROUTER_API_KEY
```

The bootstrap step writes everything else into `.env`. Back up `.env` afterwards: its `MASTER_KEY` decrypts the agents' wallet keys.

## 3. Run

```bash
docker compose run --rm market npx tsx scripts/bootstrap.ts          # accounts, DB schema, HCS topic, merchants
```

Fund the two accounts it prints with testnet USDC at https://faucet.circle.com (Hedera Testnet), then:

```bash
sudo ./deploy/nginx.sh you@email.com                                 # Nginx site + certificates for the 4 hosts
docker compose up -d --build
docker compose run --rm market npx tsx scripts/bootstrap.ts verify   # test-buys each route; all must say "active"
```

Check with `curl https://api.$DOMAIN/listings`, which should list 3 routes, or open `https://DOMAIN`.

## 4. Connect an agent

```bash
docker compose run --rm market npx tsx scripts/issue-token.ts my-agent    # -> {"token":"h402_..."}
claude mcp add --transport http h402 https://api.DOMAIN/mcp --header "Authorization: Bearer h402_..."
```

In the agent, run `wallet_status`. It shows the agent's own account; fund it from the faucet, then use `search_services` and `call_service`.

## Day to day

```bash
set -a; . ./.env; set +a                       # puts $DOMAIN etc. in this shell
docker compose logs -f market                  # or supplier, report-agent, web
git pull && docker compose up -d --build       # update
docker compose run --rm market npx tsx scripts/pay-once.ts https://supplier.$DOMAIN/search   # one paid call, HashScan link
docker compose run --rm market npx tsx scripts/verify-hcs.ts                                 # HCS vs mirror check
docker compose run --rm -v "$PWD:/out" market npx tsx scripts/ledger.ts --out /out/ledger.json   # report agent ledger
```

## If something fails

| Symptom | Fix |
|---|---|
| certbot fails | The DNS records don't point at this VM yet, or ports 80/443 are closed in the cloud firewall. |
| `verify`: `challenge not found` | Run `docker compose up -d` again. The supplier and report agent read their challenge from `.env` at start. |
| `verify`: `test purchase failed` / `INSUFFICIENT_TOKEN_BALANCE` | Fund TESTBUYER (and REPORT) at the faucet. |
| `bad_fee_payer` or the facilitator times out | Check `curl https://hedera.007575.xyz/supported`. To use another facilitator, set `FACILITATOR_URL=` in `.env`. |
| A container restarts in a loop | Check `docker compose logs <service>`. The usual cause is an empty or wrong value in `.env`. |
