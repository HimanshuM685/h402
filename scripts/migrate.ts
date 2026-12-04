import "./load-env.ts";
import { applySchema, sql } from "../packages/shared/src/db.ts";
await applySchema();
console.log("schema applied");
await sql.end();
