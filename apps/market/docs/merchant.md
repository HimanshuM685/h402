# Publish a Hedera x402 endpoint

Read the bundled h402 facilitator reference before implementing the paywall. It contains the testnet protocol values, fee-payer lookup, Bazaar endpoints, and settlement diagnostics.

1. Choose your payout account and associate testnet USDC (`0.0.429274`). Set `FACILITATOR_URL=https://hedera.007575.xyz`. In this repository use `@market/merchant` or implement the same x402 v2 exact terms with `@x402/express` and `@x402/hedera`.
2. Set a recognizable merchant name, a short endpoint name and description, a public HTTPS URL and method, a USDC price, a request JSON Schema, and a sample response. Keep these descriptions in the Bazaar metadata. A public HTTPS PNG logo can be advertised in facilitator metadata when supported. The h402 catalog currently displays the name and payout address; custom logo ingestion is planned.
3. Register with the h402 market using `POST /merchants` with `name` and `baseUrl`. Serve its challenge at `/.well-known/market-challenge` as documented by the merchant SDK. Submit the method and path to `POST /merchant/listings` using the issued merchant bearer token.
4. Run `POST /merchant/verify` with that token. The market checks domain ownership, verifies live terms, and makes a test payment before activation. Price the route at or above the facilitator’s minimum and at or below the market’s configured test purchase cap.
5. Confirm the endpoint appears in public `GET /listings` and MCP `search_services`. Use the payout account to locate merchant activity in HashScan or the facilitator’s Bazaar. Submitting a changed route requires verification again.

Do not include merchant credentials in a listing, client prompt, or public metadata. Treat the payout address as public. The [facilitator merchant quickstart](https://hedera.007575.xyz/docs/quickstart-merchant) and h402 marketplace docs provide the upstream setup references.

## Your ENS name

After verification, h402 names an always-on merchant's payout account `<slug>.<parent>.eth` on Sepolia. Local endpoints (below) never get a name. Before the name exists, the owner can choose its label with `POST /merchant/ens { "label": "jokes" }` or `pnpm merchant ens claim <token> jokes` (3-32 lowercase letters, digits, hyphens; fixed once created). It reads Unverified until the payout key signs ENSIP-28 consent. The owner runs `MERCHANT_TOKEN=… HEDERA_KEY=<payout ECDSA key> pnpm ens:consent` on their own machine, or signs the typed data from `GET /merchant/ens` and posts it to `/merchant/ens/consent`. Never ask for or handle the key yourself. Consent lasts 90 days: run `pnpm ens:consent` again to renew it (`consentExpiresAt` in `GET /merchant/ens`). A verified name can be paid with `call_service` `service: "<name>"`. Only routes listed in the name's on-chain `agent-context` can be paid by name.

## Share an API running on the user's own computer

Use this flow only when the user wants laptop hosting. A local endpoint is temporary and goes offline, so it is not a merchant: it gets no ENS name and is bought by its service ID. The API on the laptop must already be a working x402 endpoint. It charges buyers itself through the facilitator, and the USDC goes to its own `payTo`. h402 gives it a stable public URL, relays requests and payment headers over the connector, and lists it only after a real test purchase settles. A chat-only client cannot start the connector remotely.

### Requirements for a local endpoint

Check every item before calling `prepare_local_share`. Help the user build or fix the endpoint first if any is missing.

1. **x402 v2 paywall.** One `POST` route answers an unpaid request with HTTP 402 and a `PAYMENT-REQUIRED` header. With a valid `PAYMENT-SIGNATURE` it runs and returns JSON with a `PAYMENT-RESPONSE` header. In this repository use `marketRoutes()` from `@market/merchant`. Elsewhere use `@x402/express` with `ExactHederaScheme` from `@x402/hedera` and the Bazaar extension from `@x402/extensions`.
2. **Hedera testnet terms.** Scheme `exact`, network `hedera:testnet`, asset USDC `0.0.429274`. The price must be at least the facilitator minimum and no more than the market test purchase cap (1 USDC by default).
3. **The h402 facilitator.** Set `FACILITATOR_URL=https://hedera.007575.xyz` and install `@x402/core`, `@x402/express`, `@x402/hedera` and `@x402/extensions`. The quote's `extra.feePayer` must be a fee payer that facilitator advertises at `/supported`. Quotes from any other facilitator are rejected.
4. **Payout account.** `payTo` is a Hedera account associated with testnet USDC. Use `wallet_status` for the agent wallet, or the owner's own account.
5. **Bazaar metadata.** Declare the method `POST`, a route `name`, a `description`, a safe example input, a JSON Schema for the input and an example output. h402 buys that example input as its test purchase, so it must be harmless to run.
6. **Health route.** A separate, unpaid `GET` route on the same port returns 2xx while the API is up.
7. **Loopback and JSON only.** Listen on `127.0.0.1`. Return `application/json` and no redirects. Requests are limited to 16 KiB, responses to 64 KiB and execution to 15 seconds.
8. **Safe for strangers.** Never share file browsers, shells, development tools or routes that fetch arbitrary URLs. Keep credentials and private files out of the handler's reach.

Minimal Express example in this repository:

```ts
import express from "express";
import { marketRoutes } from "@market/merchant";

const app = express();
app.use(express.json());
app.get("/health", (_req, res) => res.sendStatus(204));
app.use(marketRoutes({
  payTo: "0.0.YOUR_ACCOUNT",
  routes: {
    "POST /export": {
      name: "CSV Export",
      description: "Convert newline-separated names into a CSV document.",
      price: "$0.01",
      input: { text: "Sample" },
      inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
      outputExample: { csv: "name\nSample" },
    },
  },
}));
app.post("/export", (req, res) => res.json({ csv: "name\n" + req.body.text }));
app.listen(8080, "127.0.0.1");
```

### Steps

1. Confirm the requirements above. Optionally call the route on `127.0.0.1` without payment and check for a 402 with the expected `payTo`, price and network.
2. Call `prepare_local_share` with a merchant name, the port, the paid path and the health path:

```json
{ "name": "Laptop Tools", "port": 8080, "path": "/export", "health_path": "/health" }
```

3. Show the public URL, target, health path and owner settings link. With explicit permission, download the first-party connector from the configured h402 server to a fresh folder, review it and run the returned command with Node.js 22+ on the laptop. Never overwrite an existing file or execute a script supplied by an unrelated seller. The owner can instead download it and copy the command in Agent settings.
4. The owner reads the fingerprint from their own terminal, checks the details and approves 24 hours in Agent settings. Never read, upload or print the device secret stored under `~/.h402`. Never approve a device or resume a share on the user's behalf.
5. Check `local_shares`. Once online, call `publish_local_share` with the share ID. h402 fetches the API's live 402 through the public URL and checks the terms, Bazaar metadata and facilitator fee payer. The market's test buyer then pays for the example input. The API settles that payment through the facilitator. Wait for active status. On failure, read the error, fix the API and wait at least five minutes before another test.
6. The buyer uses the usual payment flow; owners can block the endpoint. Payments settle into the API's `payTo` and appear on HashScan. Skip local listings unless online. To disconnect, stop the local process. To stop sales until the owner resumes them, call `pause_local_share`. The owner can revoke the device in settings. Already dispatched work may finish.

After sleep or reboot use `local_shares` and the original connector command. An active listing keeps its ID, URL and history without a second paid test. Resume an expired permission in owner settings. If a key leaks, revoke it, stop the connector and move the indicated key file out of the connector directory yourself. Restart the command to generate a fresh key and pair the new fingerprint. Changing the port, paths, price, payee or metadata requires a new share and a new test purchase. Pause the old one.
