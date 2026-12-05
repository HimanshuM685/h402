// The agent itself (its Hedera key's EVM alias, a delegate via Enhanced Access Control) sets its com.h402.price-usd.
//   pnpm ens:price <report|supplier|quote> <usd>    sends setText from the alias (needs Sepolia ETH on it)
// The price must match what the route quotes: pnpm buy refuses a quote above the advertised price.
import { encodeFunctionData } from "viem";
import { sql } from "../packages/shared/src/db.ts";
import { PRICE_KEY, dnsEncode } from "../packages/shared/src/ens.ts";
import { resolverAbi, send, walletFrom } from "../packages/shared/src/ens-tx.ts";

const [label, usd] = process.argv.slice(2);
const keyEnv = { report: "REPORT_KEY", supplier: "SUPPLIER_KEY", quote: "QUOTE_KEY" }[label as "report"];
if (!keyEnv || !usd) throw new Error("usage: pnpm ens:price <report|supplier|quote> <usd>");
if (!/^\d+(\.\d{1,6})?$/.test(usd) || Number(usd) <= 0) throw new Error("price must be a positive plain decimal with at most 6 places, e.g. 0.10");
const [row] = await sql`SELECT name, resolver FROM ens_names WHERE label = ${label}`;
await sql.end();
if (!row) throw new Error(`no ens_names row for ${label}; run pnpm ens:setup first`);
const agent = walletFrom(keyEnv);
console.log(`${row.name}: signing as the agent's alias ${agent.account.address}`);
await send(agent, { to: row.resolver, data: encodeFunctionData({ abi: resolverAbi, functionName: "setText", args: [dnsEncode(row.name), PRICE_KEY, usd] }) }, `${PRICE_KEY}=${usd}`);
