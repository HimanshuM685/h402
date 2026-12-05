// Issue a 24-hour bearer token for a judge or reviewer: $0.10 budget, h402's own endpoints pre-approved.
// Usage: pnpm token:judge [name]
import { approveBuiltIns, toAtomic } from "../apps/market/src/catalog.ts";
import { issueToken } from "../apps/market/src/signer.ts";
import { sql } from "../packages/shared/src/db.ts";
import { PUBLIC_URL } from "../packages/shared/src/pins.ts";

const name = process.argv[2] ?? `judge-${new Date().toISOString().slice(0, 16)}`;
const expiresAt = new Date(Date.now() + 24 * 3600_000);
const { profileId, token } = await issueToken(name, expiresAt);
await sql`UPDATE budgets SET limit_atomic = ${toAtomic(0.10).toString()} WHERE profile_id = ${profileId} AND spent + reserved <= ${toAtomic(0.10).toString()}`;
const approved = await approveBuiltIns(profileId);
console.log(JSON.stringify({ name, token, expiresAt, budgetUsd: 0.10, approvedListings: approved }, null, 2));
console.log(`\nclaude mcp add --transport http h402 ${PUBLIC_URL}/mcp --header "Authorization: Bearer ${token}"`);
console.log("Then ask the agent: run wallet_status, fund the printed account at https://faucet.circle.com, and call a search.");
await sql.end();
