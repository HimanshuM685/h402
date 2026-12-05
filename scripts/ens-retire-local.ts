// Retire ENS names that were created before local shares were excluded: names whose payee never had an always-on
// h402 listing (only local shares or Bazaar imports). Prints them; --apply writes com.h402.status=paused and an empty
// agent-context on chain with ENS_OPERATOR_KEY, then marks the row retired so h402 stops showing the name.
//   pnpm ens:retire-local            list only
//   pnpm ens:retire-local --apply    pause on chain and retire
import { sql } from "../packages/shared/src/db.ts";
import { STATUS_KEY } from "../packages/shared/src/ens.ts";
import { walletFrom, writeRecords } from "../packages/shared/src/ens-tx.ts";
import { agentContext } from "../apps/market/src/ens-agents.ts";

const apply = process.argv[2] === "--apply";
// Any status counts: a merchant whose listing is pending, verifying or disabled is still a merchant.
const rows = await sql`SELECT pay_to, name, resolver FROM ens_names e WHERE status <> 'retired'
  AND NOT EXISTS (SELECT 1 FROM merchant_listings l WHERE l.pay_to = e.pay_to)`;
if (!rows.length) console.log("no names to retire");
const op = apply ? walletFrom("ENS_OPERATOR_KEY") : undefined;
for (const r of rows) {
  console.log(`${r.name} -> ${r.pay_to}${apply ? "" : " (dry run; pass --apply)"}`);
  if (!op) continue;
  if (r.resolver) await writeRecords(op, r.name, r.resolver, [
    { type: "text", key: STATUS_KEY, value: "paused" },
    { type: "text", key: "agent-context", value: await agentContext(r.pay_to) },
  ]);
  await sql`UPDATE ens_names SET status = 'retired' WHERE pay_to = ${r.pay_to}`;
}
await sql.end();
