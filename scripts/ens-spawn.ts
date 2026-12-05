// Spawn an agent name for one verified listing: <slug>.<ENS_PARENT_NAME> on the operator's shared resolver, with records.
//   pnpm ens:spawn <listingId>
// Bounded by ENS_SPAWN_DAILY_CAP (Sepolia gas; stops fake merchants flooding the namespace).
import { sql } from "../packages/shared/src/db.ts";
import { STATUS_KEY } from "../packages/shared/src/ens.ts";
import { agentRecords, aliasOf, parentName, slug } from "../apps/market/src/ens-agents.ts";
import { ensureName, ensureResolver, walletFrom, writeRecords } from "./ens-tx.ts";

const id = process.argv[2];
if (!/^\d+$/.test(id ?? "")) throw new Error("usage: pnpm ens:spawn <listingId>");
const [l] = await sql`SELECT l.id, l.pay_to, l.display_name, l.source, l.status, m.name AS merchant
  FROM listings l JOIN merchants m ON m.id = l.merchant_id WHERE l.id = ${id}`;
if (!l || l.status !== "active" || l.source !== "h402") throw new Error(`listing ${id} is not an active h402-verified listing`);

const op = walletFrom("ENS_OPERATOR_KEY");
const [known] = await sql`SELECT * FROM ens_names WHERE pay_to = ${l.pay_to}`;
const resolver = known?.resolver ?? await ensureResolver(op);
let name: string, label: string;
if (known) {
  ({ name, label } = known);
  console.log(`${l.pay_to} already has ${name}; refreshing records${known.status === "retired" ? " (regrow)" : ""}`);
} else {
  const cap = Number(process.env.ENS_SPAWN_DAILY_CAP ?? 5);
  const [{ n }] = await sql`SELECT count(*)::int AS n FROM ens_names WHERE created_at > now() - interval '1 day'`;
  if (n >= cap) throw new Error(`ENS_SPAWN_DAILY_CAP (${cap}) reached; try tomorrow`);
  label = slug(l.display_name || l.merchant) || `listing-${l.id}`;
  const [taken] = await sql`SELECT 1 FROM ens_names WHERE label = ${label}`;
  if (taken) label = `${label.slice(0, 32 - String(l.id).length - 1)}-${l.id}`;
  name = `${label}.${parentName()}`;
}
await ensureName(op, name, resolver);
const alias = await aliasOf(l.pay_to);
if (!alias) console.warn(`${l.pay_to} has no EVM alias: publishing records without an address (unverifiable by name)`);
await writeRecords(op, name, resolver, (await agentRecords(l.pay_to, alias)).filter(w => known?.status !== "active" || !(w.type === "text" && w.key === STATUS_KEY)));
await sql`INSERT INTO ens_names (pay_to, label, name, resolver, status) VALUES (${l.pay_to}, ${label}, ${name}, ${resolver}, 'active')
  ON CONFLICT (pay_to) DO UPDATE SET status = 'active'`;
console.log(`${name} -> ${l.pay_to}`);
await sql.end();
