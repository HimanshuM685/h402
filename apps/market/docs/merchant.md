# Publish a Hedera x402 endpoint

Read the bundled h402 facilitator reference before implementing the paywall. It contains the testnet protocol values, fee-payer lookup, Bazaar endpoints, and settlement diagnostics.

1. Choose your payout account and associate testnet USDC (`0.0.429274`). Set `FACILITATOR_URL=https://hedera.007575.xyz`. In this repository use `@market/merchant` or implement the same x402 v2 exact terms with `@x402/express` and `@x402/hedera`.
2. Set a recognizable merchant name, a short endpoint name and description, a public HTTPS URL and method, a USDC price, a request JSON Schema, and a sample response. Keep these descriptions in the Bazaar metadata. A public HTTPS PNG logo can be advertised in facilitator metadata when supported. The h402 catalog currently displays the name and payout address; custom logo ingestion is planned.
3. Register with the h402 market using `POST /merchants` with `name` and `baseUrl`. Serve its challenge at `/.well-known/market-challenge` as documented by the merchant SDK. Submit the method and path to `POST /merchant/listings` using the issued merchant bearer token.
4. Run `POST /merchant/verify` with that token. The market checks domain ownership, verifies live terms, and makes a test payment before activation. Price the route at or above the facilitator’s minimum and at or below the market’s configured test purchase cap.
5. Confirm the endpoint appears in public `GET /listings` and MCP `search_services`. Use the payout account to locate merchant activity in HashScan or the facilitator’s Bazaar. Submitting a changed route requires verification again.

Do not include merchant credentials in a listing, client prompt, or public metadata. Treat the payout address as public. The [facilitator merchant quickstart](https://hedera.007575.xyz/docs/quickstart-merchant) and h402 marketplace docs provide the upstream setup references.
