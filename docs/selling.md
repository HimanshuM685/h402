# Selling a route

A merchant is any HTTPS service that answers an unpaid request with an x402 402 quote and settles through the facilitator. To appear as a verified listing in h402, the merchant proves it controls its origin and lets h402's test buyer make one real purchase. To sell from a laptop instead of a public server, see [laptop-sharing.md](laptop-sharing.md).

## 1. Put a price on an Express route

In this repository, use `marketRoutes()` from `@market/merchant`. It adds the x402 middleware, the Bazaar discovery metadata and the `/.well-known/market-challenge` route.

```ts
marketRoutes({
  payTo: "0.0.1234",          // your Hedera account; it must be associated with testnet USDC
  routes: {
    "POST /search": {
      name: "Knowledge Search", // shown as the endpoint title in the marketplace
      price: "$0.01",
      description: "Search Hedera documentation",
      input: { query: "Hedera consensus" },  // example input; h402's test purchase sends exactly this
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

`payTo` receives every payment and groups your listings into one merchant profile. Listings without a `name` show a title derived from the route. Outside this repository you can do the same with `@x402/express`, `ExactHederaScheme` from `@x402/hedera` and the Bazaar extension from `@x402/extensions`.

**Retries are not charged twice.** When a buyer sends an `Idempotency-Key` (16 to 200 visible ASCII characters) with a paid call, `marketRoutes()` keeps the settled response. A retry with the same key and body gets that response and its `PAYMENT-RESPONSE` receipt back, marked `Idempotent-Replayed: true`, without a new 402 or a second settlement. Reusing a key with a different body returns `422`, and a retry while the first call is still running returns `409`. Responses are kept in memory for 24 hours (up to 1,000 by default, configurable with `idempotency: { ttlMs, maxEntries }`), so a restart forgets them. Anyone holding the key and body can read the stored response, so use random keys.

The route must quote `exact` on `hedera:testnet` in USDC `0.0.429274`, and its fee payer must be one that a trusted facilitator advertises at `/supported`. Set `FACILITATOR_URL=https://hedera.007575.xyz` (the default). The example input must be safe to run, because h402 pays for it.

## 2. Pick a price that h402 can test-buy

Two limits apply to a route from an outside merchant:

- The facilitator will not settle less than 0.01 USDC.
- h402's test buyer will not pay more than `TEST_PURCHASE_MAX_USD` (default $1) for one test purchase.

With default settings an outside route can cost from $0.01 to $1. The built-in supplier and report routes always allow at least $0.10. Operators can change the cap, limit test purchases to listed origins with `MERCHANT_ALLOWLIST` (laptop shares are exempt; owner pairing gates those), and set a daily total with `TEST_PURCHASE_DAILY_CAP_USD` (default $2). See `.env.example`.

## 3. Register and verify

With the CLI against a running market (`MARKET_URL`, default `http://localhost:4000`):

```bash
pnpm merchant register "My Shop" https://shop.example.com 'POST /search'
# prints a merchant token (keep it secret) and a challenge
# serve the challenge: set MARKET_CHALLENGE=<challenge> on the merchant and restart it
pnpm merchant verify <merchant token>
```

The same steps over HTTP:

| Request | Body | Auth |
|---|---|---|
| `POST /merchants` | `{ "name", "baseUrl" }` | none. Returns `merchantId`, `challenge`, `token`. |
| `POST /merchant/listings` | `{ "method", "path" }` | `Bearer <merchant token>` |
| `POST /merchant/verify` | `{}` | `Bearer <merchant token>` |
| `POST /merchant/listings/:id/disable` | none | `Bearer <merchant token>` |

`baseUrl` must be a public HTTPS origin, and every listed route must be on that origin. Methods can be GET, POST, PUT, PATCH or DELETE. Each merchant can have up to `MAX_LISTINGS_PER_MERCHANT` listings (default 10). Registration and verification are limited to 5 calls per hour per IP address.

## What verification does

`apps/market/src/catalog.ts`:

1. Fetch `/.well-known/market-challenge` from your origin and look for the challenge. No redirects are followed.
2. Claim each pending listing, so two verify calls at once never buy the same route twice.
3. Fetch the live 402 quote. It must have an `exact` / `hedera:testnet` / USDC option, Bazaar metadata, a method that matches the listing, a price under the test-purchase cap and a known facilitator fee payer.
4. The test buyer signs the payment. h402 decodes the signed bytes and checks they move exactly the quoted amount from the test buyer to your `payTo`, the same check it runs on agent purchases. Then it sends the example input with the payment.
5. If your route answered 2xx and the payment settled, the listing becomes `active`. The `listing.published` (or `listing.updated`) event and the `payment.settled` event go into the HCS outbox in the same database transaction.

A failed listing goes back to `pending` with the error, and you can verify again.

## Changing a listing

Re-submitting a route with `POST /merchant/listings` (new method, price change, re-enabling after disable) sends it back to `pending`, and it needs another verify. Every verify makes a new test purchase, because the route, payee or handler may have changed since the last one. For outside merchants these all count against the operator's daily test-purchase cap.

Agents approve a specific listing version. When a listing changes, its version goes up and owners must approve it again.

If your route was already imported from the facilitator's Bazaar, run `POST /merchant/verify` once to prove you control the origin, then add the route again to take it over.

## Bazaar and facilitator metadata

The facilitator keeps its own directory, the Bazaar. It finds your endpoint after its first settled payment, or you can register it up front with `POST /discovery/register` (`payTo`, optional `network: "testnet"`, up to 25 public HTTPS endpoint URLs or `{ url, method }` entries). The facilitator fetches a live 402 to check the payee and network. Route metadata gives it `serviceName`, `iconUrl`, `description`, `tags` and the MIME type. `@market/merchant` maps your route `name` to `serviceName`. The Bazaar groups merchants by payout account. See the [Bazaar guide](https://hedera.007575.xyz/docs/bazaar).

h402 imports every Hedera testnet USDC endpoint in the Bazaar as an unverified listing, at most once a minute (`BAZAAR_SYNC_SECONDS`). A listing that drops out of the Bazaar is disabled after it has been missing for 10 minutes. Your own verified listing always wins over an import of the same URL.

## An ENS name for your listing

Every verified merchant gets a name under h402's parent on Sepolia that points to its payout account, so buyers can check where USDC goes and agents can pay it by name. Names are for always-on merchant endpoints only: a local endpoint shared from a laptop (see the MCP guide) is temporary, is not a merchant, and never gets a name or appears under one. Three steps, all with your merchant token (set `MARKET_URL` to the market, e.g. `https://api.h402.007575.xyz`):

```bash
pnpm merchant ens claim <merchant token> jokes        # optional: choose jokes.<parent>.eth
HEDERA_KEY=<payout account ECDSA key> pnpm merchant ens consent <merchant token>   # make it Verified
pnpm merchant ens <merchant token>                    # name, verified, next step
```

**Choosing the label (optional).** `POST /merchant/ens { "label": "jokes" }` reserves `jokes.<parent>.eth`, before or after verification, as long as your name does not exist yet. Labels are 3–32 lowercase letters, digits or hyphens, starting and ending with a letter or digit. A few are reserved (`report`, `supplier`, `h402`, `www`, `api`, … plus the operator's `ENS_RESERVED_LABELS`). A label already used in h402 or registered on chain is refused. Once the name is created it is fixed. Without a claim, the name is made from your service name.

**Creation.** Once your listing passes verification, h402 gives your payout account the name, such as `jokes.<parent>.eth` (up to `ENS_SPAWN_DAILY_CAP`, default 5 new names a day). If the limit was reached, checking `GET /merchant/ens` retries and says why; the operator can also run `pnpm ens:spawn <listingId>`. The name shows next to your listing at once, marked **Unverified**. It lists only your own verified routes. When you verify another route, the name's records are refreshed to include it. Another merchant whose quote names the same payout account cannot add routes to your name.

**Verification.** To make it **Verified**, your payout account signs ENSIP-28 consent that the name may list it. Run `pnpm merchant ens consent <token>` from your own machine. `MERCHANT_TOKEN=… HEDERA_KEY=… pnpm ens:consent` does the same against the hosted market. The key never leaves your machine, and h402 checks the signature before publishing it.

| Request | Body | Auth |
|---|---|---|
| `GET /merchant/ens` | none | `Bearer <merchant token>`. Name, `verified`, `claimedLabel`, `nextStep`, `consentExpiresAt`, and the EIP-712 `typedData` to sign. |
| `POST /merchant/ens` | `{ "label" }` | `Bearer <merchant token>`. Reserve a label before the name exists. |
| `POST /merchant/ens/consent` | `{ "signature", "expiresAt" }` | `Bearer <merchant token>`. The signed `typedData`. |

After that, agents can pay you by name (`call_service` with `service: "jokes.<parent>.eth"`), and your `/agents/<name>` page shows buyers how. `GET /merchant/ens` shows your name, whether it is verified, and the exact EIP-712 payload, if you prefer to sign with another wallet and `POST /merchant/ens/consent { signature, expiresAt }` yourself. Consent lasts 90 days. Run `pnpm ens:consent` again in the last 30 days to renew it, or at any time with `--renew`; `GET /merchant/ens` returns the current expiry as `consentExpiresAt`. A proof that would expire sooner than the published one is refused. The payout account needs an ECDSA key with an EVM alias. An ED25519 payout account gets no name, because it could never be verified.

## Checking it worked

Your route should appear in `GET /listings` and in `search_services`. Use your payout account to find payments on HashScan or on the facilitator's Bazaar pages. Never put merchant tokens or other credentials in listing text, prompts or metadata. Treat the payout account as public.
