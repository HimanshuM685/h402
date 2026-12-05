// Merchant onboarding against a running marketplace.
//   register <name> <baseUrl> <METHOD /path>...   -> prints merchant token + challenge (serve it via MARKET_CHALLENGE)
//   verify <token>                                 -> marketplace checks challenge, test-buys each route, activates
//   ens <token>                                    -> your ENS name, whether it is Verified, and the next step
//   ens claim <token> <label>                      -> choose <label>.<parent>.eth (before the name is created)
//   ens consent <token> [--renew]                  -> sign consent with HEDERA_KEY (payout key, stays local): Verified
import { merchantApi, publishConsent } from "../packages/shared/src/ens-consent-client.ts";
const MARKET = process.env.MARKET_URL ?? "http://localhost:4000";
const [cmd, ...a] = process.argv.slice(2);

async function call(path: string, body: unknown, token?: string) {
  const r = await fetch(`${MARKET}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
  const j = await r.json();
  if (!r.ok) throw new Error(`${path}: ${JSON.stringify(j)}`);
  return j;
}

if (cmd === "register") {
  const [name, baseUrl, ...routes] = a;
  const m = await call("/merchants", { name, baseUrl });
  for (const r of routes) {
    const [method, path] = r.split(" ");
    console.log(await call("/merchant/listings", { method, path }, m.token));
  }
  console.log(`\nmerchant token (keep secret): ${m.token}\nset MARKET_CHALLENGE=${m.challenge} on the merchant, restart it, then:\n  pnpm merchant verify ${m.token}`);
} else if (cmd === "verify") {
  console.log(JSON.stringify(await call("/merchant/verify", {}, a[0]), null, 2));
} else if (cmd === "ens") {
  const [sub, ...rest] = ["claim", "consent"].includes(a[0]) ? a : ["status", ...a];
  const [token, label] = rest;
  if (!token) throw new Error("usage: merchant ens [claim|consent] <token> [label]");
  if (sub === "claim") {
    if (!label) throw new Error("usage: merchant ens claim <token> <label>");
    console.log(JSON.stringify(await merchantApi(MARKET, token)("/merchant/ens", { label }), null, 2));
  } else if (sub === "consent") {
    if (!process.env.HEDERA_KEY) throw new Error("set HEDERA_KEY to the payout account's ECDSA key (it never leaves this machine)");
    console.log(await publishConsent(MARKET, token, "HEDERA_KEY", rest.includes("--renew")));
  } else {
    const { typedData: _t, ...info } = await merchantApi(MARKET, token)("/merchant/ens");
    console.log(JSON.stringify(info, null, 2));
  }
} else {
  console.log("usage: merchant register <name> <baseUrl> 'POST /search' ... | merchant verify <token> | merchant ens [claim|consent] <token> [label]");
}
