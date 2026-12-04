// One-shot setup. Needs DOMAIN, OPERATOR_ID, OPERATOR_KEY, DATABASE_URL in .env; writes everything else back to .env.
// Safe to re-run: anything already in .env is kept.
//   docker compose run --rm market npx tsx scripts/bootstrap.ts          # accounts, schema, topic, wallets, merchants
//   docker compose run --rm market npx tsx scripts/bootstrap.ts verify   # after `up -d`: test-buy + activate the routes
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { AccountCreateTransaction, Client, Hbar, PrivateKey, TokenAssociateTransaction, TopicCreateTransaction } from "@hiero-ledger/sdk";
import { sql } from "../packages/shared/src/db.ts";
import { USDC, hashscanTx } from "../packages/shared/src/pins.ts";
import { addListing, createMerchant, merchantByToken, toAtomic, verifyMerchant } from "../apps/market/src/catalog.ts";
import { issueToken, seal } from "../apps/market/src/signer.ts";

const ENV = ".env";

/** KEY=value lines of .env (comments and blanks ignored). */
export function parseEnv(text: string) {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && m[2] !== "") out[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
  return out;
}
const fileEnv = () => (existsSync(ENV) ? parseEnv(readFileSync(ENV, "utf8")) : {});
Object.assign(process.env, fileEnv());

const has = (k: string) => !!fileEnv()[k];
function save(values: Record<string, string>) {
  const lines = Object.entries(values).filter(([k]) => !has(k)).map(([k, v]) => `${k}=${v}`);
  if (lines.length) appendFileSync(ENV, `\n${lines.join("\n")}\n`);
  Object.assign(process.env, values);
}
const need = (k: string) => { if (!process.env[k]) throw new Error(`set ${k} in .env first`); return process.env[k]!; };

async function setup() {
  const domain = need("DOMAIN");
  need("DATABASE_URL");
  const client = Client.forTestnet().setOperator(need("OPERATOR_ID"), PrivateKey.fromStringECDSA(need("OPERATOR_KEY")));
  const operatorKey = PrivateKey.fromStringECDSA(need("OPERATOR_KEY"));

  if (!has("MASTER_KEY")) save({ MASTER_KEY: randomBytes(32).toString("hex") });

  for (const name of ["SUPPLIER", "REPORT", "TESTBUYER"]) {
    if (has(`${name}_ID`)) continue;
    const key = PrivateKey.generateECDSA();
    const rc = await (await new AccountCreateTransaction()
      .setECDSAKeyWithAlias(key).setInitialBalance(new Hbar(5)).setAccountMemo(`h402:${name.toLowerCase()}`)
      .execute(client)).getReceipt(client);
    const id = rc.accountId!.toString();
    const assoc = await new TokenAssociateTransaction().setAccountId(id).setTokenIds([USDC]).freezeWith(client).sign(key);
    await (await assoc.execute(client)).getReceipt(client);
    save({ [`${name}_ID`]: id, [`${name}_KEY`]: key.toStringRaw() });
    console.log(`account ${name} = ${id}`);
  }

  await sql.unsafe(readFileSync(new URL("../db/schema.sql", import.meta.url), "utf8"));
  console.log("schema applied");

  if (!has("HCS_TOPIC_ID")) {
    const rc = await (await new TopicCreateTransaction()
      .setTopicMemo("h402 marketplace: listing + settlement events (v1)").setSubmitKey(operatorKey.publicKey)
      .execute(client)).getReceipt(client);
    save({ HCS_TOPIC_ID: rc.topicId!.toString() });
    console.log(`HCS topic ${rc.topicId}`);
  }

  if (!has("REPORT_AGENT_TOKEN")) { // the report agent spends from the same account it earns into
    const { profileId, token } = await issueToken("report-agent");
    const s = seal(Buffer.from(PrivateKey.fromStringECDSA(need("REPORT_KEY")).toBytesRaw()));
    await sql`INSERT INTO wallet_keys (profile_id, enc_key, iv, tag) VALUES (${profileId}, ${s.enc}, ${s.iv}, ${s.tag})
      ON CONFLICT (profile_id) DO UPDATE SET enc_key = EXCLUDED.enc_key, iv = EXCLUDED.iv, tag = EXCLUDED.tag`;
    await sql`UPDATE profiles SET wallet_state = 'ready', hedera_account = ${need("REPORT_ID")} WHERE id = ${profileId}`;
    await sql`UPDATE budgets SET limit_atomic = ${toAtomic(5).toString()} WHERE profile_id = ${profileId}`;
    save({ REPORT_AGENT_TOKEN: token });
  }

  const merchants = [
    { env: "SUPPLIER", name: "h402 supplier", host: `https://supplier.${domain}`, routes: ["POST /search", "POST /extract"] },
    { env: "REPORT", name: "h402 report agent", host: `https://report.${domain}`, routes: ["POST /report"] },
  ];
  for (const m of merchants) {
    if (has(`${m.env}_MERCHANT_TOKEN`)) continue;
    const created = await createMerchant(m.name, m.host);
    const merchant = await merchantByToken(created.token);
    for (const r of m.routes) { const [method, path] = r.split(" "); await addListing(merchant, method, path); }
    save({ [`${m.env}_MERCHANT_TOKEN`]: created.token, [`${m.env}_CHALLENGE`]: created.challenge });
    console.log(`merchant ${m.name} registered (${m.routes.join(", ")})`);
  }
  client.close();

  console.log(`
Done. Next:
  1. Fund with testnet USDC at https://faucet.circle.com (Hedera Testnet):
       TESTBUYER ${process.env.TESTBUYER_ID}   (pays activation test purchases)
       REPORT    ${process.env.REPORT_ID}   (report agent buys evidence)
  2. sudo ./deploy/nginx.sh you@email.com
  3. docker compose up -d --build
  4. docker compose run --rm market npx tsx scripts/bootstrap.ts verify`);
}

async function verify() {
  for (const env of ["SUPPLIER", "REPORT"]) {
    const merchant = await merchantByToken(need(`${env}_MERCHANT_TOKEN`));
    if (!merchant) throw new Error(`${env}_MERCHANT_TOKEN not found in DB; re-run bootstrap`);
    for (const r of await verifyMerchant(merchant)) {
      const tx = (r as any).testPurchaseTx;
      console.log(`${env} listing ${r.listingId}: ${r.status}${tx ? ` ${hashscanTx(tx)}` : ""}${(r as any).error ? ` (${(r as any).error})` : ""}`);
    }
  }
  console.log(`\ncatalog: https://api.${need("DOMAIN")}/listings`);
}

if (process.argv[1]?.endsWith("bootstrap.ts")) {
  await (process.argv[2] === "verify" ? verify() : setup());
  await sql.end();
}
