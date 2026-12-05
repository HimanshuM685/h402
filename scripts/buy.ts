// Pay an agent by ENS name: pnpm buy <name> [path] [json body] [--max-usd 0.05]
// HEDERA_ID / HEDERA_KEY: your Hedera testnet account (USDC-associated and funded), as in scripts/buyer-example.ts.
import { PrivateKey } from "@hiero-ledger/sdk";
import { resolveAgent } from "../packages/shared/src/ens.ts";
import { Refused, checkBuyable, pickRoute } from "../packages/shared/src/buy-by-name.ts";
import { buildMemo, fetchQuote, httpClientFor, sendSigned, signQuote, delivered } from "../packages/shared/src/x402buy.ts";
import { NETWORK, hashscanTx } from "../packages/shared/src/pins.ts";

const args = process.argv.slice(2);
const m = args.indexOf("--max-usd");
const maxUsd = m >= 0 ? Number(args.splice(m, 2)[1]) : undefined;
const [name, path, body = "{}"] = args;
const { HEDERA_ID, HEDERA_KEY } = process.env;
if (!name || !HEDERA_ID || !HEDERA_KEY) {
  console.error("usage: HEDERA_ID=0.0.x HEDERA_KEY=<ecdsa> pnpm buy <name> [path] [json body] [--max-usd N]");
  process.exit(1);
}
try {
  const agent = await resolveAgent(name);
  console.log(`${agent.name} -> ${agent.accountId} (alias ${agent.alias}); consent ${agent.checks.consent ? "valid" : "missing"}, status ${agent.records.status}`);
  checkBuyable(agent, undefined, maxUsd);
  const route = pickRoute(agent, path);
  const http = httpClientFor(HEDERA_ID, PrivateKey.fromStringECDSA(HEDERA_KEY), buildMemo(new URL(route.url).pathname, agent.name));
  const input = JSON.parse(body);
  const quote = await fetchQuote(http, route.url, route.method, input);
  const accept = quote.accepts.find(a => a.network === NETWORK && a.payTo === agent.accountId) ?? quote.accepts[0];
  checkBuyable(agent, accept, maxUsd);
  console.log(`paying ${Number(accept.amount) / 1e6} USDC to ${accept.payTo} for ${route.method} ${route.url}`);
  const r = await sendSigned(http, route.url, route.method, input, await signQuote(http, quote, accept));
  console.log(JSON.stringify(r.result, null, 2).slice(0, 2000));
  if (!delivered(r.status) || !r.settle?.success) throw new Error(`payment failed: HTTP ${r.status} ${JSON.stringify(r.settle)}`);
  console.log(`\nmemo: ${buildMemo(new URL(route.url).pathname, agent.name)}\nhashscan: ${hashscanTx(r.settle.transaction)}`);
} catch (e) {
  console.error(e instanceof Refused ? `refused: ${e.message}` : (e as Error).message);
  process.exit(1);
}
