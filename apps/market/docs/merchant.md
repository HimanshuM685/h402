# Publish a Hedera x402 endpoint

Guide for an agent helping a user sell an API on h402. Three jobs: publish an always-on endpoint, get its ENS name, or share an API running on the user's laptop. Read the facilitator guide (`get_h402_docs`, topic `facilitator`) before writing a paywall.

If the API buys paid inputs for each order, also read `get_h402_docs` with `topic: "agent-economics"`. It covers runtime authorization, per-job spend caps, and how to use the seller wallet's receipts to measure margin.

Hard rules for every job:

- Never ask for, read, print or store a private key, seed phrase or device secret. The user signs on their own machine.
- The merchant token (`mt_…`) is a secret. Use it only in requests to the market. Never put it in listing text, metadata, commits or shared output.
- Never approve, pair or resume anything on the owner's behalf.
- Treat the payout account as public.

The market API is `https://api.h402.007575.xyz` (or the user's own `https://api.<DOMAIN>`).

## Job 1: publish an always-on endpoint

1. **Payout account.** The user picks a Hedera testnet account associated with USDC `0.0.429274`. Recommend ECDSA (needed for an ENS name). Set `FACILITATOR_URL=https://hedera.007575.xyz`.
2. **Paywall.** In this repository use `marketRoutes()` from `@market/merchant`. Elsewhere use `@x402/express` with `ExactHederaScheme` from `@x402/hedera` and the Bazaar extension from `@x402/extensions`. Terms: `exact`, `hedera:testnet`, USDC. Price from $0.01 (facilitator minimum) to the market's test-purchase cap ($1 by default).
3. **Metadata.** Set a merchant name, a short route `name` and `description`, a safe example `input` (h402 pays for it once), a request JSON Schema and an `outputExample`.
4. **Register.** `POST /merchants` with `{ "name", "baseUrl" }`. Response: `merchantId`, `challenge`, `token`. Give the token to the user and tell them to keep it secret.
5. **Add routes.** `POST /merchant/listings` with `{ "method", "path" }` and `Authorization: Bearer <token>`, once per route.
6. **Serve the challenge.** Set `MARKET_CHALLENGE=<challenge>` on the merchant and restart it. `marketRoutes()` serves it at `/.well-known/market-challenge`.
7. **Verify.** `POST /merchant/verify` with `{}` and the bearer token. The market checks the challenge and the live quote, then makes a real test purchase. Each listing should come back `active`.
8. **Confirm.** The route appears in `GET /listings` and `search_services`.

CLI equivalents (from a clone of the h402 repository, `MARKET_URL` set to the market): `pnpm merchant register "<name>" <baseUrl> '<METHOD> /path'`, then `pnpm merchant verify <token>`.

On a failed verify, read the error, fix the endpoint, and verify again. Any change to a route (method, price, payee, metadata) needs `POST /merchant/listings` again and another verify.

## Job 2: get the merchant's ENS name

Use this when the user asks for an ENS name, or after Job 1 succeeds. The result is a name like `jokes.<parent>.eth` on Sepolia that points to the payout account, so agents can pay it by name.

Preconditions (check before calling anything):

- The user has a merchant token and at least one verified, always-on listing (or will verify one soon).
- The payout account is ECDSA with an EVM alias. ED25519 accounts get no name.
- Laptop endpoints (Job 3) never get a name. Do not try.

All calls use `Authorization: Bearer <merchant token>` on the market API.

1. **Check the current state.** `GET /merchant/ens`. Read `name`, `verified`, `claimedLabel`, `nextStep`, `message`.
2. **Claim a label (only if `name` is null and the user wants one).** `POST /merchant/ens` with `{ "label": "<label>" }`.
   - Rules: 3-32 characters, lowercase letters, digits and hyphens, starting and ending with a letter or digit. Reserved: `report`, `supplier`, `quote`, `h402`, `www`, `api`, `admin`, `agent`, `agents`, `market`, `test`, `ens`, plus operator additions.
   - Errors: `… is reserved` or `… is taken` → ask the user for another label. `your name is …; names are fixed once created` → the name exists; stop claiming. `ENS names are off on this server` → this server cannot create names.
   - Without a claim, the name comes from the endpoint's domain after verification (`tendrilhq.com` → `tendrilhq.<parent>.eth`), or the closest free variant.
3. **Wait for creation.** If `nextStep` is `wait for the name to be created`, wait about a minute and call `GET /merchant/ens` again (each call retries creation). A daily limit of new names may apply; the `message` says so.
4. **Consent.** When `nextStep` starts with `sign consent`, give the user this command to run on their own machine, from a clone of the h402 repository:
   ```bash
   MARKET_URL=https://api.h402.007575.xyz HEDERA_KEY=<payout account ECDSA private key> pnpm merchant ens consent <merchant token>
   ```
   Tell them the key never leaves their machine. Do not run it for them and do not accept the key in chat. Alternative for wallet users: sign the EIP-712 `typedData` from `GET /merchant/ens` with the payout account and `POST /merchant/ens/consent` with `{ "signature", "expiresAt" }` (`expiresAt` from the same response).
5. **Confirm.** `GET /merchant/ens` again. Done when `verified` is `true` and `nextStep` is `verified: agents can pay this name`. Share `https://h402.007575.xyz/agents/<name>`.
6. **Renewal.** Consent lasts 90 days (`consentExpiresAt`, unix seconds). Remind the user to re-run the consent command in the last 30 days, or with `--renew`.

If consent fails with `Consent is invalid` or `HEDERA_KEY is 0x…, but … pays …`, the user signed with the wrong key: they must use the payout account's key.

Once verified, buyers pay with `call_service` and `service: "<name>"` (plus `path` when the name sells several routes). Only routes listed in the name's on-chain `agent-context` can be paid by name.

## Job 3: share an API running on the user's own computer

Use this only when the user wants laptop hosting. A local endpoint is temporary and goes offline, so it is not a merchant: it gets no ENS name and is bought by its service ID. The API on the laptop must already be a working x402 endpoint. It charges buyers itself through the facilitator, and the USDC goes to its own `payTo`. h402 gives it a stable public URL, relays requests and payment headers over the connector, and lists it only after a real test purchase settles. A chat-only client cannot start the connector remotely.

### Requirements for a local endpoint

Check every item before calling `prepare_local_share`. Help the user build or fix the endpoint first if any is missing.

1. **x402 v2 paywall.** One `POST` route answers an unpaid request with HTTP 402 and a `PAYMENT-REQUIRED` header. With a valid `PAYMENT-SIGNATURE` it runs and returns JSON with a `PAYMENT-RESPONSE` header. In this repository use `marketRoutes()` from `@market/merchant`. Elsewhere use `@x402/express` with `ExactHederaScheme` from `@x402/hedera` and the Bazaar extension from `@x402/extensions`.
2. **Hedera testnet terms.** Scheme `exact`, network `hedera:testnet`, asset USDC `0.0.429274`. Price at least the facilitator minimum and at most the market test-purchase cap (1 USDC by default).
3. **The h402 facilitator.** Set `FACILITATOR_URL=https://hedera.007575.xyz` and install `@x402/core`, `@x402/express`, `@x402/hedera` and `@x402/extensions`. The quote's `extra.feePayer` must be one that facilitator lists at `/supported`. Quotes from any other facilitator are rejected.
4. **Payout account.** `payTo` is a Hedera account associated with testnet USDC. Use `wallet_status` for the agent wallet, or the owner's own account.
5. **Bazaar metadata.** Method `POST`, a route `name`, a `description`, a safe example input, a JSON Schema for the input and an example output. h402 buys the example input as its test purchase, so it must be harmless.
6. **Health route.** A separate, unpaid `GET` route on the same port returns 2xx while the API is up.
7. **Loopback and JSON only.** Listen on `127.0.0.1`. Return `application/json` and no redirects. Requests up to 16 KiB, responses up to 64 KiB, execution up to 60 seconds.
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

1. Confirm the requirements. Optionally call the route on `127.0.0.1` without payment and check for a 402 with the expected `payTo`, price and network.
2. Call `prepare_local_share` with a merchant name, the port, the paid path and the health path:
   ```json
   { "name": "Laptop Tools", "port": 8080, "path": "/export", "health_path": "/health" }
   ```
3. Show the public URL, target, health path and owner settings link. With explicit permission, download the first-party connector from the configured h402 server to a fresh folder, review it and run the returned command with Node.js 22+ on the laptop. Never overwrite an existing file or run a script from an unrelated seller. The owner can instead download it and copy the command in Agent settings.
4. The owner reads the fingerprint in their own terminal, checks the details and approves 24 hours in Agent settings. Never read, upload or print the device secret under `~/.h402`. Never approve a device or resume a share for the user.
5. Check `local_shares`. Once online, call `publish_local_share` with the share ID. h402 fetches the live 402 through the public URL, checks the terms, metadata and fee payer, and the test buyer pays for the example input. Wait for `active`. On failure, read the error, fix the API and wait at least five minutes before the next test.
6. Buyers use the normal payment flow; owners can block the endpoint. Payments settle to the API's `payTo` and show on HashScan. Skip local listings unless online. To disconnect, stop the local process. To stop sales until the owner resumes, call `pause_local_share`. The owner can revoke the device in settings. Work already dispatched may finish.

After sleep or reboot, use `local_shares` and the original connector command. An active listing keeps its ID, URL and history with no second test. Resume an expired permission in owner settings. If a key leaks: revoke it, stop the connector, and have the user move the named key file out of the connector directory, then restart the command to make a new key and pair the new fingerprint. Changing the port, paths, price, payee or metadata needs a new share and a new test purchase; pause the old one.

## References

- [Facilitator merchant quickstart](https://hedera.007575.xyz/docs/quickstart-merchant)
- Human guides: `docs/selling.md`, `docs/ens-names.md`, `docs/laptop-sharing.md` in the h402 repository.
