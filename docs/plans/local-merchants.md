Status: partly done

# Local merchant plan

Moved here from the README. The user-facing guide is [docs/laptop-sharing.md](../laptop-sharing.md).

Goal: a seller can ask a terminal-capable MCP client to share one x402 API from their laptop. The API charges buyers itself through the facilitator on Hedera testnet. h402 hosts a stable public URL, passes requests and payment headers through, and lists the route only after a real test purchase settles. The seller runs the application and pays its compute costs. No external tunnel provider or router changes are required.

- [x] Persist one stable public URL per share, linked to the wallet-authenticated profile, and require browser approval.
- [x] Pair a first-party Node connector by fingerprint. Relay only one approved loopback POST path over outbound HTTPS. Check a separate read-only health path and expire stale connections.
- [x] Add MCP tools, owner controls, per-endpoint availability, merchant summaries and setup instructions.
- [x] Test disconnection, reconnection, pause, revocation and access boundaries locally.
- [x] Require the local API to be an x402 v2 endpoint: `exact` scheme, `hedera:testnet`, USDC `0.0.429274`, Bazaar metadata and a fee payer from the configured facilitator. Price and payee come from the API, not from the share.
- [x] Turn the relay into a pass-through. Forward `PAYMENT-SIGNATURE` to the laptop and return the API's status, `PAYMENT-REQUIRED`, `PAYMENT-RESPONSE` and JSON body. Rewrite the quoted resource URL to the public share URL. Keep one-time payment claims, rate limits and the verification-only test buyer.
- [x] Document the endpoint requirements in the MCP seller guide and the public MCP docs.
- [x] Test with a local `@market/merchant` API behind the connector and a simulated facilitator.
- [ ] Verify a paid laptop call through the deployed facilitator and a real wallet.
