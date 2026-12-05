# Security model and known limits

**What this is:** how h402 protects keys, money and accounts, and where it stops.
**Who it is for:** anyone deciding how far to trust it. Everything runs on Hedera testnet. The design is fine for test money; read the limits before using it with anything real.

## Sign-in and access

- `/mcp` accepts OAuth access tokens (from HashPack sign-in) and operator-issued bearer tokens. OAuth needs `WALLETCONNECT_PROJECT_ID`; without it only bearer tokens work.
- OAuth uses discovery, dynamic client registration and authorization codes with S256 PKCE. A sign-in attempt lasts 5 minutes and a code 2 minutes; both are single-use.
- Access tokens last 1 hour. Refresh tokens rotate on use. A client's grant lasts 30 days and the owner can revoke it in Agent settings. Postgres stores only token hashes.
- Browser sign-in and owner settings use separate HttpOnly cookies. The owner session lasts 30 minutes.
- Budget and block changes need the owner's browser session. An agent cannot raise its own budget or unblock a listing.
- `/mcp` rejects requests whose `Origin` is not the market's own origin.

## Keys and money

- **Agent wallet keys** are encrypted with AES-256-GCM using `MASTER_KEY` and stored in Postgres. Back up `MASTER_KEY`: without it the keys are lost. For real funds, use a managed KMS and an isolated signer, or Hedera's non-custodial [Agent Accounts](https://hedera.com/blog/introducing-hedera-agent-accounts/).
- **The signer** checks the listing version, the budget and the live quote, and decodes the signed transfer before sending ([payments.md](payments.md)). A transaction already submitted can still settle after the owner blocks a listing.
- **`ENS_OPERATOR_KEY`** is a Sepolia-only key from the environment, used by the market and the `ens:*` scripts. It is never printed or stored. Each agent's own EVM alias can edit only `com.h402.status` and `com.h402.price-usd` on its resolver (ENSv2 Enhanced Access Control), so a leaked agent key cannot redirect payments.
- **Merchant payout keys** never reach h402. Consent for an ENS name is signed on the merchant's own machine; only the signature is sent ([ens-names.md](ens-names.md)).
- **New wallets cost the operator HBAR.** Capped at `MAX_NEW_WALLETS_PER_HOUR` (20) and `MAX_NEW_WALLETS_PER_DAY` (100); sign-in and wallet pages are rate limited per IP.
- **Test purchases cost the operator USDC.** Outside merchants register freely and every verify pays again, so `TEST_PURCHASE_DAILY_CAP_USD` bounds that spend. `TEST_PURCHASE_MAX_USD` caps one purchase, and `MERCHANT_ALLOWLIST` can limit test purchases to named origins. A test purchase stays counted even if the merchant fails it, because the merchant may still hold a signed transfer.

## Merchant input

- Registration and verification accept only HTTPS origins whose DNS addresses are all public, follow no redirects and are rate limited, because they make the market fetch a URL someone else chose. The address is checked before the fetch, not pinned, so a DNS rebind in between is still possible.
- Bazaar imports are limited to public HTTPS hostnames. The check is by hostname only: a public name that resolves to a private IP would pass.
- Merchant names and descriptions are untrusted. The MCP returns them under `untrusted_merchant_text` and tells agents to treat them as data.
- ENS record text (such as `agent-context`) is written by the name's owner. `resolve_agent` returns it under `untrusted_ens_text`. h402 never trusts its own database for ENS identity: each name is resolved on Sepolia and checked against the mirror node. Results are cached 60 seconds (30 after a failure); `pnpm buy` skips the cache. `/ens` routes allow 120 requests per minute per IP.

## Deployment

- Only the market container gets the full `.env`. The supplier, report and quote agents get explicit lists and never see `OPERATOR_KEY`, `MASTER_KEY` or the test buyer key. Only the quote agent gets `UNISWAP_API_KEY`. The frontend gets no secrets.
- API responses carry baseline security headers (`nosniff`, `no-referrer`, `DENY` framing); Nginx adds HSTS. Internal errors return a generic message.
- Rate limits and the laptop relay queue live in memory in one process. More than one market replica needs a shared store first.

## Known limits

- HCS records what the marketplace reported and when. HashScan shows each payment independently. A marketplace that leaves events out cannot be proven wrong by HCS alone.
- Settling after a 2xx means buyers pay only for delivered responses. It does not prove the response was good.
- Custodial keys sit in Postgres, encrypted with a key from the environment.
- Bazaar listings (`verified: false`) are payable without an h402 test purchase. Every purchase still checks the live payee and price.
- One default agent per wallet account. No wallet recovery yet.
- ENSIP-28 consent lasts 90 days. Merchants renew with `pnpm merchant ens consent`; the operator renews the built-in names with `scripts/ens-setup.ts`. Otherwise the name stops verifying.
- Hedera has no CAIP-350 profile, so ENS records name Hedera testnet by its EVM chain, `eip155:296`.
- Testnet only.
