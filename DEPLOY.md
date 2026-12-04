# Deploy h402 (Oracle VM + Docker Compose)

Runs 5 containers on one VM, with Neon as the database:

| Container | Public host | Serves |
|---|---|---|
| `market` | `MARKET_HOST` | catalog page, `/listings`, `/mcp` (agents), `/api/*`, merchant API |
| `supplier` | `SUPPLIER_HOST` | paid `POST /search`, `POST /extract` |
| `report-agent` | `REPORT_HOST` | paid `POST /report` |
| `facilitator` | `FACILITATOR_HOST` | Amnt x402 facilitator: `/supported /verify /settle /discovery/resources` |
| `caddy` | ports 80/443 | HTTPS for all four hosts (automatic Let's Encrypt certificates) |

Total time: about 30–45 minutes, most of it waiting on the faucet and DNS.

---

## 1. Prerequisites

- Oracle VM running Ubuntu 22.04/24.04. ARM (Ampere) or x86 both work. Aim for at least 2 GB RAM, or add swap (see Troubleshooting).
- A Neon project with its `DATABASE_URL` (`?sslmode=require`).
- An OpenRouter API key.
- A Hedera testnet account from https://portal.hedera.com: account ID and **ECDSA** private key (hex). This is `OPERATOR`.

Install Docker on the VM:

```bash
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker $USER && newgrp docker
docker compose version   # must print v2.x
```

## 2. Open ports 80 and 443 (Oracle needs both steps)

1. **In the cloud console:** Networking → your VCN → Security Lists → Add Ingress Rules. Source `0.0.0.0/0`, TCP, destination ports `80,443`.
2. **On the VM:** Oracle's Ubuntu images block these ports in iptables.
   ```bash
   sudo iptables -I INPUT 6 -p tcp -m multiport --dports 80,443 -j ACCEPT
   sudo apt-get install -y iptables-persistent && sudo netfilter-persistent save
   ```

## 3. DNS

Create four A records pointing at the VM's public IP, for example:

```
market.h402.example.com       A  <VM_IP>
supplier.h402.example.com     A  <VM_IP>
report.h402.example.com       A  <VM_IP>
facilitator.h402.example.com  A  <VM_IP>
```

**No domain?** Use sslip.io. It needs no setup, and Caddy still gets real certificates:
`market.<VM_IP>.sslip.io`, `supplier.<VM_IP>.sslip.io`, `report.<VM_IP>.sslip.io`, `facilitator.<VM_IP>.sslip.io`
(write the IP with dots, e.g. `market.129.146.1.2.sslip.io`).

## 4. Clone and configure

```bash
git clone <your-repo-url> h402 && cd h402
cp .env.example .env
alias dc='docker compose -f deploy/docker-compose.yml --env-file .env'   # used below; add to ~/.bashrc
```

Edit `.env`:

| Variable | Required | Value |
|---|---|---|
| `OPERATOR_ID`, `OPERATOR_KEY` | yes | portal.hedera.com account (ECDSA hex key) |
| `DATABASE_URL` | yes | Neon connection string |
| `MASTER_KEY` | yes | `openssl rand -hex 32`. **Back it up.** Without it the stored agent wallet keys cannot be decrypted. |
| `OPENROUTER_API_KEY` | yes | your key |
| `LLM_MODEL` | no | default `google/gemini-2.5-flash` |
| `FACILITATOR_URL` | yes | `http://facilitator:3000` (self-hosted, reached inside the compose network) |
| `EXTRA_FACILITATOR_URLS` | no | `https://facilitator.amnt.io/testnet` (fee payers the signer also accepts; fallback) |
| `MARKET_HOST`, `SUPPLIER_HOST`, `REPORT_HOST`, `FACILITATOR_HOST` | yes | the four hostnames from step 3, **without** `https://` |
| `DEFAULT_BUDGET_USD` | no | per-agent spend limit, default `1` |
| `TEST_PURCHASE_MAX_USD`, `MAX_LISTINGS_PER_MERCHANT` | no | defaults `0.01`, `10` |
| `HBAR_USD` | no | used only for the ledger's fee line, default `0.2` |
| `*_ID`/`*_KEY` for BUYER, SUPPLIER, REPORT, FEEPAYER, TESTBUYER | filled in step 5 | |
| `HCS_TOPIC_ID`, `REPORT_AGENT_TOKEN` | filled in step 5 | |
| `SUPPLIER_CHALLENGE`, `REPORT_CHALLENGE` | filled in step 7 | |

## 5. One-time setup

These commands run inside the app image. `.env` is not copied into the image; compose passes it in.

```bash
dc build market

# 5a. create BUYER, SUPPLIER, REPORT, FEEPAYER, TESTBUYER (USDC associated on each); paste the output into .env
dc run --rm --no-deps market npx tsx scripts/setup-accounts.ts
```

**5b. Fund with testnet USDC** at https://faucet.circle.com (choose **Hedera Testnet**). Fund:
- `BUYER_ID`, which you use for demo buys and `pay-once`
- `TESTBUYER_ID`, which pays for the activation test purchases (each $0.01 or less)
- `REPORT_ID`, which needs float to buy evidence from the supplier

`FEEPAYER` already got 20 HBAR from the setup script; that pays settlement fees. Top it up from the portal faucet if it runs low.

```bash
# 5c. database schema (idempotent)
dc run --rm --no-deps market npx tsx scripts/migrate.ts

# 5d. HCS topic; paste HCS_TOPIC_ID into .env
dc run --rm --no-deps market npx tsx scripts/create-topic.ts

# 5e. bind the report agent's account to a marketplace profile (budget $5); paste the token as REPORT_AGENT_TOKEN
source .env
dc run --rm --no-deps market npx tsx scripts/import-wallet.ts report-agent $REPORT_ID $REPORT_KEY 5
```

## 6. Start

```bash
dc up -d --build
dc ps                                   # all services "running"
curl https://$FACILITATOR_HOST/supported # hedera:testnet with feePayer = your FEEPAYER_ID
curl https://$MARKET_HOST/listings       # [] (nothing activated yet)
```

The first start takes about a minute while Caddy obtains certificates.

## 7. Register and activate the merchants

Run these while the stack is up. They talk to the market inside the compose network. Use the **public** URLs so the catalog shows links outside buyers can reach.

```bash
source .env
M='dc run --rm -e MARKET_URL=http://market:4000 market npx tsx scripts/merchant.ts'

# supplier
$M register supplier https://$SUPPLIER_HOST 'POST /search' 'POST /extract'
#  -> copy the challenge into .env as SUPPLIER_CHALLENGE=..., keep the merchant token
dc up -d supplier                       # restart so it serves the challenge
$M verify <supplier merchant token>     # test-buys each route; both should come back "active"

# report agent
$M register report-agent https://$REPORT_HOST 'POST /report'
#  -> REPORT_CHALLENGE=... in .env
dc up -d report-agent
$M verify <report merchant token>
```

Check the result at `https://$MARKET_HOST/`: three active listings. Each activation's test payment is on HashScan, and the events are on `https://hashscan.io/testnet/topic/$HCS_TOPIC_ID`.

## 8. Connect an agent

```bash
dc run --rm --no-deps market npx tsx scripts/issue-token.ts my-agent   # -> {"token":"h402_..."}
```

```bash
# Claude Code
claude mcp add --transport http h402 https://$MARKET_HOST/mcp --header "Authorization: Bearer h402_..."
# Codex
export H402_TOKEN=h402_...
codex mcp add h402 --url https://$MARKET_HOST/mcp --bearer-token-env-var H402_TOKEN
```

In the agent, run `wallet_status`. It creates the agent's own Hedera account; fund it from the Circle faucet. Then try `search_services` and `call_service`.

## 9. Smoke checks

```bash
dc run --rm --no-deps market npx tsx scripts/pay-once.ts https://$SUPPLIER_HOST/search   # HashScan link
dc run --rm --no-deps market npx tsx scripts/verify-hcs.ts                               # "0 problems"
HEDERA_ID=$BUYER_ID HEDERA_KEY=$BUYER_KEY dc run --rm --no-deps -e HEDERA_ID -e HEDERA_KEY market \
  npx tsx scripts/buyer-example.ts https://$REPORT_HOST/report '{"topic":"How does x402 settle on Hedera?"}'
dc run --rm --no-deps market npx tsx scripts/ledger.ts                                   # "zero unmatched rows"
```

Add `--publish` to the ledger command to post its hash to HCS.

## 10. Operate

| Task | Command |
|---|---|
| Logs | `dc logs -f market` (or `supplier`, `report-agent`, `facilitator`, `caddy`) |
| Update to the latest code | `git pull && dc up -d --build` |
| Restart one service after changing `.env` | `dc up -d <service>` |
| Fall back to the hosted facilitator | set `FACILITATOR_URL=https://facilitator.amnt.io/testnet` in `.env`, then `dc up -d` |
| Stop everything | `dc down` (volumes keep the certificates and the facilitator log) |
| Back up | `.env` (contains `MASTER_KEY` and the account keys). Postgres lives in Neon. |

## 11. Troubleshooting

| Symptom | Fix |
|---|---|
| Caddy logs `challenge failed` / no certificate | Check DNS (`dig +short $MARKET_HOST` shows the VM IP) and that **both** step-2 rules exist. |
| `verify` reports `challenge not found` | `SUPPLIER_CHALLENGE`/`REPORT_CHALLENGE` is not set, or the service was not restarted (`dc up -d supplier`). Check with `curl https://$SUPPLIER_HOST/.well-known/market-challenge`. |
| `verify` or calls time out reaching `https://$SUPPLIER_HOST` from the market | Hairpin NAT. In `deploy/docker-compose.yml`, add to the `market` service: `extra_hosts: ["${SUPPLIER_HOST}:host-gateway", "${REPORT_HOST}:host-gateway"]`, then `dc up -d market`. |
| `bad_fee_payer` | The market cannot reach `FACILITATOR_URL/supported`. Check `dc logs facilitator`, or use the hosted fallback. |
| `TOKEN_NOT_ASSOCIATED_TO_ACCOUNT` | The payer or payee is not associated with USDC `0.0.429274`. Accounts made by `setup-accounts.ts` and agent wallets are associated automatically; check any account you added by hand. |
| `INSUFFICIENT_TOKEN_BALANCE` | Fund that account from the Circle faucet. |
| Facilitator rejects payTo | Its `PAY_TO_ALLOWLIST` is only SUPPLIER and REPORT. Outside merchants use their own facilitator, which the signer accepts if it is listed in `EXTRA_FACILITATOR_URLS`. |
| Containers killed / OOM on a 1 GB VM | Add swap: `sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile`. |
| `over_budget` | Raise the agent's limit in SQL: `UPDATE budgets SET limit_atomic = 5000000 WHERE profile_id = <id>;` (atomic units, 6 decimals). |
