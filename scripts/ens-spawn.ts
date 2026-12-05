// Spawn or refresh the agent name for one verified listing's payee: <slug>.<ENS_PARENT_NAME>, with records.
//   pnpm ens:spawn <listingId>
// The market does this on its own after activation (apps/market/src/ens-agents.ts); this is the manual retry.
// Bounded by ENS_SPAWN_DAILY_CAP (Sepolia gas; stops fake merchants flooding the namespace).
import { sql } from "../packages/shared/src/db.ts";
import { spawnName } from "../apps/market/src/ens-agents.ts";

const id = process.argv[2];
if (!/^\d+$/.test(id ?? "")) throw new Error("usage: pnpm ens:spawn <listingId>");
const [l] = await sql`SELECT pay_to FROM merchant_listings WHERE id = ${id} AND status = 'active'`;
if (!l) throw new Error(`listing ${id} is not an active h402-verified always-on listing (local endpoints do not get ENS names)`);
console.log(`${await spawnName(l.pay_to)} -> ${l.pay_to}`);
await sql.end();
