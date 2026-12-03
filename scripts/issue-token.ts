// Issue a bearer token for an agent account (v1 auth). Usage: pnpm token <subject>
import { issueToken } from "../apps/market/src/signer.ts";
import { sql } from "../packages/shared/src/db.ts";
const subject = process.argv[2];
if (!subject) throw new Error("usage: issue-token <subject>");
console.log(JSON.stringify(await issueToken(subject)));
await sql.end();
