# Sell a route on h402

**What this is:** how to list your own paid HTTPS route and get it verified.
**Who it is for:** developers with a public server. No server? See [laptop-sharing.md](laptop-sharing.md).

A merchant is any HTTPS service that answers an unpaid request with an x402 402 quote and settles through the facilitator. To become a verified listing, you prove you control your origin, and h402's test buyer makes one real purchase.

## The short version

1. Add `marketRoutes()` to your Express app, with your payout account and a price.
2. Register your origin and route. Save the merchant token.
3. Serve the challenge, then verify. h402 test-buys your route.
4. Optional: get an ENS name. See [ens-names.md](ens-names.md).

## Before you start

- A public HTTPS origin, such as `https://shop.example.com`.
- A Hedera testnet payout account associated with testnet USDC (`0.0.429274`). Use an ECDSA account if you want an ENS name later.
- `FACILITATOR_URL=https://hedera.007575.xyz` on your server (the default).
- This repository cloned, with `pnpm install` run, for the `pnpm merchant` commands.

## Step 1: Put a price on your route

Use `marketRoutes()` from `@market/merchant`. It adds the x402 paywall, the Bazaar metadata and the challenge route.

```ts
marketRoutes({
  payTo: "0.0.1234",          // your payout account
  routes: {
    "POST /search": {
      name: "Knowledge Search", // title in the marketplace
      price: "$0.01",
      description: "Search Hedera documentation",
      input: { query: "Hedera consensus" },  // h402's test purchase sends exactly this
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

- `payTo` gets every payment. It also groups your listings into one merchant profile.
- `input` must be safe to run: h402 pays for it once.
- Outside this repository, do the same with `@x402/express`, `ExactHederaScheme` from `@x402/hedera` and the Bazaar extension from `@x402/extensions`.

Your quote must be `exact` on `hedera:testnet` in USDC `0.0.429274`, and its fee payer must be one a trusted facilitator lists at `/supported`.

### Pick a price h402 can test-buy

| Limit | Value |
|---|---|
| Lowest price | $0.01 (the facilitator minimum) |
| Highest price | `TEST_PURCHASE_MAX_USD`, default $1 |

Built-in h402 routes always allow at least $0.10. Operators can also restrict test purchases to listed origins (`MERCHANT_ALLOWLIST`) and cap the daily total (`TEST_PURCHASE_DAILY_CAP_USD`, default $2).

### Retries are not charged twice

When a buyer sends an `Idempotency-Key` (16 to 200 visible ASCII characters), `marketRoutes()` keeps the settled response. A retry with the same key and body gets the same response and receipt (`Idempotent-Replayed: true`), with no new charge. The same key with another body gets `422`. A retry while the first call still runs gets `409`. Responses are kept in memory for 24 hours (up to 1,000; change with `idempotency: { ttlMs, maxEntries }`), so a restart forgets them. Anyone with the key and body can read the stored response, so use random keys.

## Step 2: Register

Run on your machine, pointed at the market:

```bash
export MARKET_URL=https://api.h402.007575.xyz
```

```bash
pnpm merchant register "My Shop" https://shop.example.com 'POST /search'
```

It prints:

- a **merchant token** (`mt_…`): keep it secret, you need it for every later step;
- a **challenge**: the string you serve next.

## Step 3: Serve the challenge and verify

1. Set `MARKET_CHALLENGE=<challenge>` on your server and restart it. `marketRoutes()` serves it at `/.well-known/market-challenge`.
2. Verify:
   ```bash
   pnpm merchant verify <merchant token>
   ```
3. Each route should come back `active`. If not, read the error, fix it, run verify again.

What verify does:

1. Fetches `/.well-known/market-challenge` from your origin (no redirects) and looks for the challenge.
2. Claims each pending listing, so two verifies at once never buy the same route twice.
3. Fetches your live 402 quote. It needs an `exact` / `hedera:testnet` / USDC option, Bazaar metadata, the right method, a price under the cap and a known fee payer.
4. The test buyer signs the payment. h402 checks the signed bytes move exactly the quoted amount to your `payTo`, then sends your example input with it.
5. If your route answered 2xx and the payment settled, the listing goes `active`. The listing and payment events go to the HCS audit trail.

A failed listing goes back to `pending` with the error.

## Step 4: Check it worked

- Your route shows in `GET https://api.h402.007575.xyz/listings` and in the MCP's `search_services`.
- Your payout account shows the test payment on HashScan.

## Step 5 (optional): Get an ENS name

Every verified always-on merchant can get a name like `jokes.h402agents.eth`, so agents can pay it by name. By default the name follows your domain (`tendrilhq.com` → `tendrilhq.h402agents.eth`). Optionally claim a label, then sign consent, by hand or with an AI agent: [ens-names.md](ens-names.md).

## Same steps over HTTP

| Request | Body | Auth |
|---|---|---|
| `POST /merchants` | `{ "name", "baseUrl" }` | none. Returns `merchantId`, `challenge`, `token`. |
| `POST /merchant/listings` | `{ "method", "path" }` | `Bearer <merchant token>` |
| `POST /merchant/verify` | `{}` | `Bearer <merchant token>` |
| `POST /merchant/listings/:id/disable` | none | `Bearer <merchant token>` |
| `GET` / `POST /merchant/ens`, `POST /merchant/ens/consent` | see [ens-names.md](ens-names.md#reference) | `Bearer <merchant token>` |

Rules: `baseUrl` must be a public HTTPS origin and every route must be on it. Methods: GET, POST, PUT, PATCH, DELETE. Up to `MAX_LISTINGS_PER_MERCHANT` listings (default 10). Registration and verification: 5 calls per hour per IP.

## Changing a listing

Re-submitting a route with `POST /merchant/listings` (new method, new price, re-enabling) sends it back to `pending`. Verify again. Every verify makes a new test purchase, because the route, payee or handler may have changed. For outside merchants each one counts against the operator's daily cap.

Already imported from the facilitator's Bazaar? Run `POST /merchant/verify` once to prove you own the origin, then add the route again to take it over.

## Bazaar and facilitator metadata

The facilitator keeps its own directory, the Bazaar. It finds your endpoint after its first settled payment, or you can register up front with `POST /discovery/register` (`payTo`, optional `network: "testnet"`, up to 25 public HTTPS URLs or `{ url, method }` entries). Your route metadata gives it `serviceName` (from your route `name`), `iconUrl`, `description`, `tags` and the MIME type. See the [Bazaar guide](https://hedera.007575.xyz/docs/bazaar).

h402 imports every Hedera testnet USDC endpoint in the Bazaar as an unverified listing, at most once a minute (`BAZAAR_SYNC_SECONDS`). A listing missing from the Bazaar for 10 minutes is disabled. Your verified listing always wins over an import of the same URL.

## Keep it safe

Never put merchant tokens or other credentials in listing text, prompts or metadata. Treat your payout account as public.
