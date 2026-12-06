// One-shot setup. Needs DOMAIN, OPERATOR_ID, OPERATOR_KEY, DATABASE_URL in .env; writes everything else back to .env.
// Safe to re-run: existing accounts, topic, wallets and merchants are reused.
//   docker compose run --rm market npx tsx scripts/bootstrap.ts          # accounts, schema, topic, wallets, merchants
//   docker compose run --rm market npx tsx scripts/bootstrap.ts verify   # after `up -d`: test-buy + activate the routes
import "./load-env.ts"; // must stay first: db.ts and pins.ts read env at import time
import { randomBytes } from "node:crypto";
import { AccountCreateTransaction, Client, Hbar, PrivateKey, TokenAssociateTransaction, TopicCreateTransaction } from "@hiero-ledger/sdk";
import { applySchema, sql } from "../packages/shared/src/db.ts";
import { sha256 } from "../packages/shared/src/canon.ts";
import { SUPPLIER_PRICE_USD, USDC, hashscanTx } from "../packages/shared/src/pins.ts";
import { addListing, merchantByToken, toAtomic, verifyMerchant } from "../apps/market/src/catalog.ts";
import { issueToken, seal } from "../apps/market/src/signer.ts";
import { readEnvFile, upsertEnv } from "./env-file.ts";

const ENV = ".env";
const has = (k: string) => !!readEnvFile(ENV)[k];
const save = (values: Record<string, string>) => { upsertEnv(ENV, values); Object.assign(process.env, values); };
const need = (k: string) => { if (!process.env[k]) throw new Error(`set ${k} in .env first`); return process.env[k]!; };

async function setup() {
  const domain = need("DOMAIN");
  need("DATABASE_URL");
  const operatorKey = PrivateKey.fromStringECDSA(need("OPERATOR_KEY"));
  const client = Client.forTestnet().setOperator(need("OPERATOR_ID"), operatorKey);

  await applySchema();
  console.log("schema applied");

  if (!has("MASTER_KEY")) {
    const [{ n }] = await sql`SELECT count(*)::int AS n FROM wallet_keys`;
    if (n > 0) throw new Error(`database already holds ${n} wallet keys sealed with an existing MASTER_KEY; restore it into .env (a new one would make them unreadable)`);
    save({ MASTER_KEY: randomBytes(32).toString("hex") });
  }

  for (const name of ["SUPPLIER", "REPORT", "QUOTE", "TESTBUYER"]) {
    if (!has(`${name}_ID`)) {
      const key = PrivateKey.generateECDSA();
      const rc = await (await new AccountCreateTransaction()
        .setECDSAKeyWithAlias(key).setInitialBalance(new Hbar(5)).setAccountMemo(`h402:${name.toLowerCase()}`)
        .execute(client)).getReceipt(client);
      save({ [`${name}_ID`]: rc.accountId!.toString(), [`${name}_KEY`]: key.toStringRaw() }); // save before anything else can fail
      console.log(`account ${name} = ${rc.accountId}`);
    }
    // Associate USDC every run: cheap, and it completes an association a crashed run left out.
    const assoc = await new TokenAssociateTransaction().setAccountId(need(`${name}_ID`)).setTokenIds([USDC])
      .freezeWith(client).sign(PrivateKey.fromStringECDSA(need(`${name}_KEY`)));
    await (await assoc.execute(client)).getReceipt(client).catch(e => {
      if (!String(e).includes("TOKEN_ALREADY_ASSOCIATED")) throw e;
    });
  }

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
    { env: "SUPPLIER", name: "h402 supplier", base: `https://supplier.${domain}`, routes: ["POST /search", "POST /extract"] },
    { env: "REPORT", name: "h402 report agent", base: `https://report.${domain}`, routes: ["POST /report"] },
    { env: "QUOTE", name: "h402 Uniswap quote agent", base: `https://quote.${domain}`, routes: ["POST /quote", "POST /depth", "GET /tokens", "POST /swap-plan", "GET /swap-status"] }, // POST /swap-tx is sold but not listed: its test purchase needs a real signed permit
  ];
  for (const m of merchants) {
    let merchant = has(`${m.env}_MERCHANT_TOKEN`) ? await merchantByToken(need(`${m.env}_MERCHANT_TOKEN`)) : undefined;
    if (merchant && merchant.base_url !== m.base) merchant = undefined; // DOMAIN changed: register the new origin
    if (!merchant) {
      // Reuse our earlier merchant row for this origin (new token + challenge) instead of creating orphans.
      // Prefer the row that owns these routes, so addListing never conflicts with another row's listing.
      const token = `mt_${randomBytes(24).toString("hex")}`;
      const challenge = `h402-${randomBytes(16).toString("hex")}`;
      const urls = m.routes.map(r => new URL(r.split(" ")[1], m.base).toString());
      const [existing] = await sql`SELECT id FROM merchants mr WHERE base_url = ${m.base}
        ORDER BY EXISTS (SELECT 1 FROM listings l WHERE l.merchant_id = mr.id AND l.url = ANY(${urls})) DESC, id LIMIT 1`;
      if (existing) await sql`UPDATE merchants SET token_hash = ${sha256(token)}, challenge = ${challenge}, name = ${m.name} WHERE id = ${existing.id}`;
      else await sql`INSERT INTO merchants (name, base_url, challenge, token_hash) VALUES (${m.name}, ${m.base}, ${challenge}, ${sha256(token)})`;
      save({ [`${m.env}_MERCHANT_TOKEN`]: token, [`${m.env}_CHALLENGE`]: challenge });
      merchant = await merchantByToken(token);
    }
    for (const r of m.routes) {
      const [method, path] = r.split(" ");
      const [listed] = await sql`SELECT 1 FROM listings WHERE url = ${new URL(path, m.base).toString()} AND merchant_id = ${merchant!.id}`;
      if (!listed) await addListing(merchant, method, path); // never reset an already active listing
    }
    console.log(`merchant ${m.name}: ${m.routes.join(", ")}`);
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
  let failed = 0;
  for (const env of ["SUPPLIER", "REPORT", "QUOTE"]) {
    try {
      const merchant = await merchantByToken(need(`${env}_MERCHANT_TOKEN`));
      if (!merchant) throw new Error(`${env}_MERCHANT_TOKEN not in DB; re-run bootstrap`);
      if (env === "SUPPLIER") {
        const outdated = await sql`SELECT method, url FROM listings
          WHERE merchant_id = ${merchant.id} AND status = 'active'
          AND method = 'POST' AND url IN (${new URL("/search", merchant.base_url).href}, ${new URL("/extract", merchant.base_url).href})
          AND price_atomic < ${toAtomic(SUPPLIER_PRICE_USD).toString()}`;
        for (const listing of outdated) await addListing(merchant, listing.method, listing.url);
      }
      const results = await verifyMerchant(merchant);
      if (!results.length) console.log(`${env}: nothing pending (already active?)`);
      for (const r of results as any[]) {
        if (r.status !== "active") failed++;
        console.log(`${env} listing ${r.listingId}: ${r.status}${r.testPurchaseTx ? ` ${hashscanTx(r.testPurchaseTx)}` : ""}${r.error ? ` (${r.error})` : ""}`);
      }
    } catch (e) { failed++; console.log(`${env}: ${(e as Error).message}`); }
  }
  console.log(`\ncatalog: https://api.${need("DOMAIN")}/listings`);
  return failed;
}

if (process.argv[2] === "verify") { const failed = await verify(); await sql.end(); process.exit(failed ? 1 : 0); }
else { await setup(); await sql.end(); }
