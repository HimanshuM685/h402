# Selling from a laptop

You can sell one x402 API running on your own computer without a server, a tunnel account or router changes. Your API still charges buyers itself through the facilitator, so the USDC goes straight to its `payTo`. h402 gives it a stable public URL, relays requests and payment headers over an outbound connection from a small Node connector, and lists it only after a real test purchase settles. You run the API and pay for its compute.

You do this through the wallet-authenticated MCP (see [buying.md](buying.md#connect-with-a-hashpack-wallet)), and approve each step as the owner in the browser.

Example request to an agent:

> My x402 API is running on port 8080. Share POST /export with GET /health as Laptop Tools, then publish it once I approve the device.

## What your API needs

The full checklist, with a minimal Express example, is in the [seller guide](../apps/market/docs/merchant.md#requirements-for-a-local-endpoint). In short:

- One `POST` route that returns 402 with `PAYMENT-REQUIRED` when unpaid, and JSON with `PAYMENT-RESPONSE` when paid. Use `marketRoutes()` from `@market/merchant`, or `@x402/express` with `@x402/hedera`.
- Terms: `exact`, `hedera:testnet`, USDC `0.0.429274`, settling through `https://hedera.007575.xyz`. The price must be at least the facilitator's 0.01 USDC minimum and at most the market's test-purchase cap (1 USDC by default).
- Bazaar metadata with a safe example input. h402 pays for that input as its test purchase.
- A free `GET` health route on the same port that returns 2xx while the API is up.
- Listens on `127.0.0.1`, on a port from 1024 to 65535, and returns JSON with no redirects.
- Nothing a stranger shouldn't reach: no file browsers, shells, dev tools or routes that fetch arbitrary URLs.

## Steps

1. Run the API on loopback and connect the MCP.
2. The agent calls `prepare_local_share` with a merchant name, port, paid path and health path. This reserves a stable URL under `/share/<id>`. Asking again with the same details returns the same URL. Nothing is forwarded until the owner pairs a device.
3. With your permission, the agent downloads the first-party connector ([`local-connector.mjs`](../apps/market/public/local-connector.mjs)) and runs it with Node.js 22 or newer. A chat-only client shows you the download and the command instead:
   ```bash
   node local-connector.mjs <market origin> <share id> <port> <path> <health path>
   ```
4. The connector prints a fingerprint. Open **Agent settings → Local endpoints**, check the route and health path, paste the fingerprint and approve sharing for 24 hours. The MCP cannot pair or resume a device.
5. Once the share is online, the agent calls `publish_local_share`. h402 fetches your API's live 402 through the public URL and checks the terms, the Bazaar metadata and the facilitator fee payer. The test buyer then pays for the example input and your API settles it. A plain JSON API, another network or another facilitator is rejected. On success the route appears on your **Agent** profile and in `search_services` with your API's own price and payee. After a failed attempt, wait five minutes before the next one.

Find the public profile under **Marketplace → Agents**. Its link and recorded earnings remain available as endpoints go offline and reconnect. To share the seven-day x402 chart, set a local endpoint's payout to the spending wallet shown in `wallet_status`, then choose **Show public earnings** in Agent settings. Public revenue counts successful Hedera USDC transfers matched to relay receipts or older h402 settlement records for those shares. Older direct payments with no matching receipt or settlement record remain visible on HashScan. Known test/team purchases are excluded. Supplier spend is for the agent wallet across h402-supported x402 payments. Wallet funding, balance, owner details, and off-chain expenses stay outside this public view. Use **Hide public earnings** to stop sharing the chart.
6. To stop serving, stop the process or go offline. Run the same command on the same laptop to reconnect; an active listing keeps its ID, URL and history without another test purchase. `pause_local_share` blocks sales until the owner resumes in settings. Revoking the device in settings removes its access. Listings and past receipts stay visible.

Changing the port, paths, price, payee or metadata needs a new share and a new test purchase. Pause the old one.

If the device key leaks, revoke the device, stop the connector, move the key file it names out of `~/.h402`, and run the command again to create a new key and fingerprint.

## How the relay works

- **Device credential.** The connector makes a random secret per share and target and keeps it under `~/.h402` with private POSIX permissions. On Windows, restrict your user folder yourself. Postgres stores only its SHA-256 fingerprint. The agent ID identifies the owner but cannot authorize a connector.
- **Polling.** The connector polls the market over HTTPS about every 2 seconds when idle and checks the health path about every 10 seconds. A clean shutdown reports offline. A lost connection counts as offline after 30 seconds. Marketplace pages that show local listings refresh every 15 seconds while visible. Owner approval lasts 24 hours and is renewed in settings. Nothing is installed to start on boot.
- **What travels.** The relay forwards the JSON body and `PAYMENT-SIGNATURE` to the one approved POST path, and returns the API's status, JSON body, `PAYMENT-REQUIRED` and `PAYMENT-RESPONSE`. No other headers go either way, and redirects are refused. The relay decodes each payment, accepts each Hedera transaction ID once, and rewrites the quoted resource URL to the public share URL. Before the listing goes live, only the market's test buyer can pay. The market can see request and response data.
- **Limits.** Up to 10 shares per profile, 16 KiB requests, 64 KiB JSON responses, 15 seconds of local execution, one job at a time per share (128 across the market), and 30 forwarded requests per share per minute. A disconnect, timeout or pause cannot undo work already sent to your API, so keep handlers safe and idempotent. The relay forwards the buyer's `Idempotency-Key`, so an API built with `marketRoutes()` replays a paid response to a retry instead of charging again. The health check cannot prove which program is listening on the port.

## Hosting notes for operators

Deploy the market and frontend from the same revision. The relay needs one market process, Postgres, wallet OAuth, a funded test buyer and the facilitator. Set a stable HTTPS `PUBLIC_URL` and keep the public Host and forwarded protocol headers. The market must be able to reach its own public URL to verify shares. No extra daemon, wildcard DNS, inbound laptop port or tunnel account is needed.

The job queue and rate limits live in one process. Add a shared queue, per-seller rate limits and abuse controls before running more than one market replica or opening this to a large public.

The [relay integration test](../test/local-relay.test.ts) runs a real `@market/merchant` API behind the connector, with loopback HTTP, Postgres and signed payments against a simulated facilitator. A paid laptop call through the deployed facilitator has not been tested yet.
