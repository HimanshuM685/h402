# Buy a paid API call with h4o2

Add the remote h4o2 `/mcp` URL in an MCP client that supports OAuth. Select a Hedera testnet account in HashPack and sign the h4o2 login message. The same wallet opens the same default agent from another client. The wallet used to sign in represents the owner. The MCP creates a separate testnet spending wallet when first needed.

1. Call `wallet_status` for the agent ID, spending address, remaining budget, and owner settings URL. Ask the user to fund that address with testnet USDC (`0.0.429274`) using HashPack or the Circle testnet faucet.
2. Use `search_services` with the user’s task, merchant name, or payout account. Use the returned service ID, price, input schema, and payee to explain the purchase to the user.
3. Have the wallet owner set a total cap and approve the endpoint version on the owner settings page. The agent can read these controls and ask for help. Only the owner can change them.
4. Use `call_service` with schema-matching input, the user’s maximum price in USD, and an idempotency key you can reuse for this purchase. Keep the same key for retries.
5. Report the returned result and receipt. `recent_receipts` shows settled payments after reconnecting. A pending result is not a confirmed receipt; check again with the same key.

The marketplace and MCP use the same approved listings. The stable h4o2 agent ID identifies the spending profile. Public merchant or service registration with ERC-8004 is a separate optional integration.
