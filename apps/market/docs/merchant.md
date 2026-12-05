# Publish a Hedera x402 endpoint

Read the bundled h4o2 facilitator reference before implementing the paywall. It contains the testnet protocol values, fee-payer lookup, Bazaar endpoints, and settlement diagnostics.

1. Choose your payout account and associate testnet USDC (`0.0.429274`). Set `FACILITATOR_URL=https://hedera.007575.xyz`. In this repository use `@market/merchant` or implement the same x402 v2 exact terms with `@x402/express` and `@x402/hedera`.
2. Set a recognizable merchant name, a short endpoint name and description, a public HTTPS URL and method, a USDC price, a request JSON Schema, and a sample response. Keep these descriptions in the Bazaar metadata. A public HTTPS PNG logo can be advertised in facilitator metadata when supported. The h4o2 catalog currently displays the name and payout address; custom logo ingestion is planned.
3. Register with the h4o2 market using `POST /merchants` with `name` and `baseUrl`. Serve its challenge at `/.well-known/market-challenge` as documented by the merchant SDK. Submit the method and path to `POST /merchant/listings` using the issued merchant bearer token.
4. Run `POST /merchant/verify` with that token. The market checks domain ownership, verifies live terms, and makes a test payment before activation. Price the route at or above the facilitator’s minimum and at or below the market’s configured test purchase cap.
5. Confirm the endpoint appears in public `GET /listings` and MCP `search_services`. Use the payout account to locate merchant activity in HashScan or the facilitator’s Bazaar. Submitting a changed route requires verification again.

Do not include merchant credentials in a listing, client prompt, or public metadata. Treat the payout address as public. The [facilitator merchant quickstart](https://hedera.007575.xyz/docs/quickstart-merchant) and h4o2 marketplace docs provide the upstream setup references.

## Share an API running on the user's own computer

Use this flow only when the user wants laptop hosting. The public URL and x402 gate run at h4o2. The local handler stays on the seller's machine. A chat-only client cannot start the connector remotely.

1. Confirm that the API is safe for strangers to call. It must listen on IPv4 loopback, accept an ordinary JSON POST, return a JSON object or array and have a separate read-only GET health route on the same port. A healthy check returns a 2xx status. Never share file browsers, shells, development tools or routes that fetch arbitrary URLs.
2. Ask which wallet should receive testnet USDC. Use `wallet_status` first for an agent payout. Ask for a safe public input that can be executed as a paid test. Its keys and primitive types define the required request schema.
3. Call `prepare_local_share` with the approved details. Example arguments:

```json
{
  "name": "CSV Export",
  "description": "Convert newline-separated names into a CSV document.",
  "port": 8080,
  "path": "/export",
  "health_path": "/health",
  "price": 0.01,
  "payout": "agent",
  "example": { "text": "Sample" }
}
```

4. Show the public URL, target, health path, terms and owner settings link. With explicit permission, download the first-party connector from the configured h4o2 server to a fresh folder, review it and run the returned command with Node.js 22+ on the laptop. Never overwrite an existing file or execute a script supplied by an unrelated seller. The owner can instead download it and copy the command in Agent settings.
5. The owner reads the fingerprint from their own terminal, checks the details and approves 24 hours in Agent settings. Never read, upload or print the device secret stored under `~/.h4o2`. Never approve a device or resume a share on the user's behalf.
6. Check `local_shares`. Once online, call `publish_local_share` with the share ID. This executes the public example using the market's test buyer. Wait for active status. After failure, diagnose it and wait at least five minutes before another test.
7. The buyer uses the usual endpoint approval and payment flow. Skip local listings unless online. To disconnect, stop the local process. To stop sales until the owner resumes them, call `pause_local_share`. The owner can revoke the device in settings. Already dispatched work may finish.

After sleep or reboot use `local_shares` and the original connector command. An active listing retains its ID, URL and history without a second paid test. Resume an expired permission in owner settings. If a key leaks, revoke it, stop the connector and move the indicated key file out of the connector directory yourself. Restart the command to generate a fresh key and pair the new fingerprint. A change to the port, paths, price, payout or metadata requires a new share. Pause the old one.
