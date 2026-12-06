# Sell from your laptop

**What this is:** how to sell one x402 API running on your own computer, with no server, tunnel account or router changes.
**Who it is for:** developers who want to try selling before they host anything.

Your API still charges buyers itself through the facilitator, so the USDC goes straight to its `payTo`. h402 gives it a stable public URL, relays requests over an outbound connection from a small Node connector, and lists it only after a real test purchase settles. You run the API and pay for its compute.

A laptop endpoint is temporary, so it is not a merchant: it never gets an ENS name. Buyers use its service ID.

## The short version

1. Run your x402 API on `127.0.0.1`.
2. Ask your agent to share it (`prepare_local_share`).
3. Run the connector the agent gives you.
4. Approve the device in Agent settings.
5. Ask the agent to publish it (`publish_local_share`).

You need the paying MCP connected with HashPack sign-in: see [buying.md](buying.md#set-up-a-paying-agent).

Example request to your agent:

> My x402 API is running on port 8080. Share POST /export with GET /health as Laptop Tools, then publish it once I approve the device.

## What your API needs

Full checklist with a minimal Express example: [merchant guide](../apps/market/docs/merchant.md#requirements-for-a-local-endpoint). In short:

- **One paid `POST` route.** Unpaid: 402 with `PAYMENT-REQUIRED`. Paid: JSON with `PAYMENT-RESPONSE`. Use `marketRoutes()` from `@market/merchant`, or `@x402/express` with `@x402/hedera`.
- **The right terms.** `exact`, `hedera:testnet`, USDC `0.0.429274`, settling through `https://hedera.007575.xyz`. Price from $0.01 to the test-purchase cap ($1 by default).
- **Bazaar metadata** with a safe example input. h402 pays for that input once as its test purchase.
- **A free health route.** `GET`, same port, returns 2xx while the API is up.
- **Loopback and JSON.** Listens on `127.0.0.1`, port 1024 to 65535, JSON only, no redirects.
- **Safe for strangers.** No file browsers, shells, dev tools, or routes that fetch any URL.

## Steps

1. **Start your API** on loopback, and connect the MCP.
2. **Share.** The agent calls `prepare_local_share` with a merchant name, port, paid path and health path. This reserves a public URL under `/share/<id>`. Asking again with the same details gives the same URL. Nothing is forwarded yet.
3. **Run the connector.** With your permission, the agent downloads the first-party connector ([`local-connector.mjs`](../apps/market/public/local-connector.mjs)) and runs it with Node.js 22 or newer. A chat-only client shows you the download and the command:
   ```bash
   node local-connector.mjs <market origin> <share id> <port> <path> <health path>
   ```
4. **Approve the device.** The connector prints a fingerprint. Open **Agent settings → Local endpoints**, check the route and health path, paste the fingerprint and approve sharing for 24 hours. The MCP cannot do this for you.
5. **Publish.** Once the share is online, the agent calls `publish_local_share`. h402 fetches your live 402 through the public URL and checks the terms, metadata and fee payer. The test buyer pays for the example input and your API settles it. On success the route shows on your **Agent** profile and in `search_services`. After a failed attempt, wait five minutes before trying again.
6. **Stop or pause.** Stop the process to go offline. Run the same command on the same laptop to reconnect: an active listing keeps its ID, URL and history, no new test purchase. `pause_local_share` blocks sales until you resume in settings. Revoking the device removes its access. Listings and past receipts stay visible.

Your public profile is under **Marketplace → Agents**. Its seven-day chart and recent HashScan receipts stay visible when you go offline. For each payout wallet, the chart is incoming x402 sales minus outgoing x402 payments, from successful testnet USDC settlements in the facilitator's logs. Endpoints that share a wallet share a chart. Known project test purchases are labeled. Funding, balance, owner details and off-chain costs are not shown.

Changing the port, paths, price, payee or metadata needs a new share and a new test purchase. Pause the old one.

If the device key leaks: revoke the device, stop the connector, move the key file it names out of `~/.h402`, and run the command again for a new key and fingerprint.

## How the relay works

- **Device credential.** The connector makes a random secret per share and keeps it under `~/.h402` with private permissions (on Windows, restrict your user folder yourself). Postgres stores only its SHA-256 fingerprint. The agent ID cannot authorize a connector.
- **Polling.** The connector polls the market over HTTPS about every 2 seconds when idle, checks the health path about every 10 seconds, and sends a heartbeat every 10 seconds during execution. A clean shutdown reports offline. A lost connection counts as offline after 30 seconds. Owner approval lasts 24 hours. Nothing starts on boot.
- **What travels.** The JSON body and `PAYMENT-SIGNATURE` go to the one approved POST path. The API's status, JSON body, `PAYMENT-REQUIRED` and `PAYMENT-RESPONSE` come back. No other headers either way; redirects are refused. Each Hedera transaction ID is accepted once. Before the listing is live, only the market's test buyer can pay. The market can see request and response data.
- **Limits.** Up to 10 shares per profile, 16 KiB requests, 64 KiB responses, 60 seconds of execution, one job at a time per share (128 across the market), 30 requests per share per minute. A disconnect or pause cannot undo work already sent to your API, so keep handlers safe and idempotent. The relay forwards the buyer's `Idempotency-Key`, so a `marketRoutes()` API replays a paid response instead of charging again. The health check cannot prove which program listens on the port.

## For operators

Deploy the market and frontend from the same revision. The relay needs one market process, Postgres, wallet OAuth, a funded test buyer and the facilitator. Set a stable HTTPS `PUBLIC_URL` and keep the public Host and forwarded protocol headers. The market must reach its own public URL to verify shares. No extra daemon, wildcard DNS, inbound port or tunnel account.

After upgrading the market, download the latest connector and restart it with the existing command to get the 60-second limit. The same laptop keeps its device key and pairing.

The job queue and rate limits live in one process. Add a shared queue, per-seller rate limits and abuse controls before running more than one market replica or opening this to a large public.

The [relay integration test](../test/local-relay.test.ts) runs a real `@market/merchant` API behind the connector, with Postgres and signed payments against a simulated facilitator. A paid laptop call through the live facilitator has not been tested yet.
