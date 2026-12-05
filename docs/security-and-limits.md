# Security model and known limits

Everything runs on Hedera testnet. The design below is fine for test money. Read the limits before using it with anything real.

## Sign-in and access

- The MCP at `/mcp` accepts two kinds of credentials: OAuth access tokens from wallet sign-in, and operator-issued bearer tokens. OAuth needs `WALLETCONNECT_PROJECT_ID`; without it only bearer tokens work.
- OAuth uses discovery, dynamic client registration and authorization codes with S256 PKCE. A wallet sign-in attempt lasts 5 minutes and an authorization code 2 minutes; both are single-use.
- Access tokens last 1 hour. Refresh tokens rotate on use. A client's grant lasts 30 days and the owner can revoke it from Agent settings. Postgres stores only hashes of tokens.
- Browser sign-in and owner settings use separate HttpOnly cookies. The owner session lasts 30 minutes.
- Budget and approval changes need the owner's browser session. An agent's MCP credential cannot raise its own budget or approve a listing.
- `/mcp` rejects requests whose `Origin` header is not the market's own origin.

## Keys and money

- Agent spending keys are encrypted with AES-256-GCM using `MASTER_KEY` from the environment and stored in Postgres. Back up `MASTER_KEY`: without it the keys cannot be decrypted. For real funds, use a managed KMS and an isolated signer, or look at Hedera's non-custodial [Agent Accounts](https://hedera.com/blog/introducing-hedera-agent-accounts/).
- The signer checks the approved listing version, the budget and the live quote, and decodes the signed transfer before it sends anything ([payments.md](payments.md)). A transaction that was already submitted can still settle after the owner revokes an approval.
- `ENS_OPERATOR_KEY` is a Sepolia-only key read from the environment, used by the market and the `ens:*` scripts. It is never printed or stored. Each agent's own EVM alias can edit only `com.h402.status` and `com.h402.price-usd` on its resolver (ENSv2 Enhanced Access Control), so a leaked agent key cannot redirect payments.
- Each new spending wallet costs the operator HBAR. New wallets for wallet sign-ins are capped at `MAX_NEW_WALLETS_PER_HOUR` (20) and `MAX_NEW_WALLETS_PER_DAY` (100), and the sign-in and wallet pages are rate limited per IP.
- Outside merchants can register freely and are paid by the operator's test buyer. Each verify pays again, so the daily total (`TEST_PURCHASE_DAILY_CAP_USD`) is what bounds that spend. Each single test purchase is capped by `TEST_PURCHASE_MAX_USD`, and `MERCHANT_ALLOWLIST` can restrict test purchases to named origins. A test purchase stays counted even when the merchant fails it, because the merchant may still hold a signed transfer it can settle.

## Merchant input

- Registration and verification only accept HTTPS origins whose DNS addresses are all public, follow no redirects and are limited per IP, because they make the market fetch a URL someone else chose. The address is checked before the fetch, not pinned, so a DNS rebind in between is still possible.
- Bazaar imports are restricted to public HTTPS hostnames. The check is by hostname only: a public name that resolves to a private IP would still pass.
- Merchant names and descriptions are untrusted. The MCP returns them under `untrusted_merchant_text` and tells agents to treat them as data.
- ENS record text (for example `agent-context`) is written by the name's owner. `resolve_agent` returns it under `untrusted_ens_text`. h402 never trusts its own database for ENS identity: each name is resolved on Sepolia and checked against the mirror node. Results are cached for 60 seconds (30 seconds after a failure). `pnpm buy` bypasses that cache. The `/ens` routes are limited to 120 requests per minute per IP.

## Deployment

- Only the market container gets the full `.env`. The supplier and report agent get an explicit list of values and never see `OPERATOR_KEY`, `MASTER_KEY` or the test buyer key. The frontend gets no secrets.
- API responses carry baseline security headers (`nosniff`, `no-referrer`, `DENY` framing), and the Nginx site adds HSTS. Internal errors return a generic message.
- Rate limits and the laptop relay queue are kept in memory in one process. Running more than one market replica needs a shared store first.

## Limits

- HCS records what the marketplace reported and when. HashScan shows each payment independently. A marketplace that leaves events out cannot be proven wrong by HCS alone.
- Settling only after a 2xx means the buyer pays only for delivered responses. It does not prove the response was good.
- Custodial keys sit in Postgres, encrypted with a key from the environment. The hosted design calls for a managed KMS and an isolated signer.
- Bazaar listings (`verified: false`) are payable without an h402 test purchase. Wallet-linked agents still need the owner to approve them, and every purchase still checks the live payee and price.
- One default agent per wallet account. No wallet recovery yet.
- ENSIP-28 consent proofs expire after 90 days. Re-run `scripts/ens-setup.ts` before then, or the name stops verifying.
- Hedera has no CAIP-350 profile, so ENS records name Hedera testnet by its EVM chain, `eip155:296`.
- Testnet only.
