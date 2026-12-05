// The agent itself (its Hedera key's EVM alias, a delegate via Enhanced Access Control) sets its com.h402.status.
//   pnpm ens:status <report|supplier|quote> <active|paused>        sends setText from the alias (needs Sepolia ETH on it)
//   pnpm ens:status <report|supplier|quote> --try-context          shows that the same alias cannot touch agent-context
import { encodeFunctionData } from "viem";
import { sql } from "../packages/shared/src/db.ts";
import { STATUS_KEY } from "../packages/shared/src/ens.ts";
import { dnsEncode } from "../packages/shared/src/ens.ts";
import { canSetText, resolverAbi, send, walletFrom } from "../packages/shared/src/ens-tx.ts";

const [label, arg] = process.argv.slice(2);
const keyEnv = { report: "REPORT_KEY", supplier: "SUPPLIER_KEY", quote: "QUOTE_KEY" }[label as "report"];
if (!keyEnv || !arg) throw new Error("usage: pnpm ens:status <report|supplier|quote> <active|paused|--try-context>");
const [row] = await sql`SELECT name, resolver FROM ens_names WHERE label = ${label}`;
await sql.end();
if (!row) throw new Error(`no ens_names row for ${label}; run pnpm ens:setup first`);
const agent = walletFrom(keyEnv);
console.log(`${row.name}: signing as the agent's alias ${agent.account.address}`);

if (arg === "--try-context") {
  const ok = await canSetText(row.resolver, agent.account.address, row.name, "agent-context");
  console.log(ok ? "agent-context: ALLOWED (delegation is too wide)" : "agent-context: reverts (EACUnauthorizedAccountRoles): the agent can only edit its delegated keys");
  process.exit(ok ? 1 : 0);
}
if (!["active", "paused"].includes(arg)) throw new Error("status must be active or paused");
await send(agent, { to: row.resolver, data: encodeFunctionData({ abi: resolverAbi, functionName: "setText", args: [dnsEncode(row.name), STATUS_KEY, arg] }) }, `${STATUS_KEY}=${arg}`);
