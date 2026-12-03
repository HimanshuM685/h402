// Merchant onboarding against a running marketplace.
//   register <name> <baseUrl> <METHOD /path>...   -> prints merchant token + challenge (serve it via MARKET_CHALLENGE)
//   verify <token>                                 -> marketplace checks challenge, test-buys each route, activates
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
} else {
  console.log("usage: merchant register <name> <baseUrl> 'POST /search' ... | merchant verify <token>");
}
