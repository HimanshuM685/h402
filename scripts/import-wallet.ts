// Bind an existing Hedera account (e.g. the report agent's) to a marketplace profile, so the agent
// spends from the same account that earns. Prints a bearer token. Usage: import-wallet <subject> <accountId> <ECDSA key hex>
import { PrivateKey } from "@hiero-ledger/sdk";
import { sql } from "../packages/shared/src/db.ts";
import { issueToken, seal } from "../apps/market/src/signer.ts";
import { toAtomic } from "../apps/market/src/catalog.ts";

const [subject, account, keyHex] = process.argv.slice(2);
if (!subject || !account || !keyHex) throw new Error("usage: import-wallet <subject> <accountId> <keyHex>");
const key = PrivateKey.fromStringECDSA(keyHex);
const { profileId, token } = await issueToken(subject);
const s = seal(Buffer.from(key.toBytesRaw()));
await sql`INSERT INTO wallet_keys (profile_id, enc_key, iv, tag) VALUES (${profileId}, ${s.enc}, ${s.iv}, ${s.tag})
  ON CONFLICT (profile_id) DO UPDATE SET enc_key = EXCLUDED.enc_key, iv = EXCLUDED.iv, tag = EXCLUDED.tag`;
await sql`UPDATE profiles SET wallet_state = 'ready', hedera_account = ${account} WHERE id = ${profileId}`;
if (process.argv[5]) await sql`UPDATE budgets SET limit_atomic = ${toAtomic(Number(process.argv[5])).toString()} WHERE profile_id = ${profileId}`;
console.log(JSON.stringify({ profileId, account, token }));
await sql.end();
