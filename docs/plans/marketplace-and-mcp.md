Status: partly done

# Marketplace, facilitator and MCP plan

This is the checklist the team used while building the public marketplace, the hosted facilitator integration and the wallet-authenticated MCP. It was moved here from the README. Ticked items shipped. Open items are still open.

## Public marketplace

h402 is the public directory for paid Hedera APIs. The browser app lives in `apps/h402-frontend`. It uses the market's active catalog and works without a user account.

- [x] Create a dedicated Next.js frontend workspace.
- [x] Connect endpoint names and merchant wallet search to the existing catalog interface.
- [x] Build the landing page and interactive prism.
- [x] Build the searchable endpoint directory and details.
- [x] Verify the frontend against a local catalog and document deployment.
- [x] Review GoPlausible and x402scan merchant discovery and adopt lowercase h402 branding.
- [x] Add a wallet-centered merchant directory, sorting, and improved catalog navigation.
- [x] Add a Docs page for the catalog, route metadata, and verification flow.
- [x] Add a public MCP setup guide with client configuration, testnet funding, spending controls, examples, and a tool reference.
- [x] Redesign WalletConnect sign-in and the spending dashboard with a budget breakdown and endpoint allowlist.
- [x] Add funding from HashPack, with a deposit form and owner approval links from the MCP.
- [x] Verify the updated UI against the local catalog.
- [x] Publish the hosted Hedera testnet facilitator (@HimanshuM685).
- [x] Review the facilitator docs and check the live capability, health, and discovery endpoints.
- [x] Set both built-in supplier routes to the hosted facilitator's 0.01 USDC minimum.
- [x] Verify a real testnet payment through the hosted facilitator: [/search settlement](https://hashscan.io/testnet/transaction/0.0.11722455%401796423061.384750657).
- [x] Show the hosted facilitator's Bazaar merchants and endpoints in the public marketplace.
- [x] Open a dedicated profile from each merchant name and View endpoints button. Profiles show Bazaar branding when published, payout details, recent payments, and the merchant's endpoints.
- [x] Add brief route and directory-view transitions with a reduced-motion fallback.
- [x] Align the marketplace, merchant profiles, docs, MCP guide and agent settings with the hosted facilitator's design: true black, Inter headings with one italic Instrument Serif phrase, text actions with arrows, outlined status pills and monospace data. The landing hero is unchanged. The agent pages keep their strict CSP, so they use system fonts instead of web fonts.
- [x] Shorten local share routes in tables, keeping the full URL in endpoint details. Checked at 1440 px and 375 px with no horizontal overflow.

The production build and browser checks passed against a local catalog with three activated routes. The local run used a simulated facilitator and inference provider. Browser checks covered desktop and mobile layouts, search and filters, wallet copy, and the prism's 2D fallback.

The updated directory was checked in desktop and narrow browser layouts. Wallet search and drill-down work against the local catalog. A 53-endpoint fixture verified pagination, sorting across catalog pages, and merchant counts.

## MCP integration milestones

- [x] Reuse the existing verified catalog and facilitator payment path.
- [x] Add Hedera wallet proof, persistent agent lookup, and revocable OAuth access per connection.
- [x] Add owner-controlled budgets and endpoint approvals, wallet status, receipts, and bundled facilitator and merchant documentation.
- [x] Expose the facilitator's Bazaar as a read-only source of discovery candidates in MCP.
- [ ] Complete the live test from two different harnesses with a real HashPack testnet account, funded agent wallet, and active merchant. Confirm the same agent ID, remaining budget, and HashScan receipt after reconnecting.
- [x] Display Bazaar entries in the public directory with merchant metadata, payment options, and h402 MCP availability.
- [ ] Evaluate ERC-8004 for public merchant identity and Hedera Agent Accounts for delegated spending.

The plan allows one default agent per verified account in this release. Additional agents and wallet recovery are follow-up work. ERC-8004 registration is optional and can start with public merchant or service identity. A buyer can pay without publishing an on-chain agent profile.
