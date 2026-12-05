import { readFileSync } from "node:fs";
import postgres from "postgres";
export const sql = postgres(process.env.DATABASE_URL!, { max: 5, idle_timeout: 20, onnotice: () => {} });

export async function applySchema() {
  const schema = readFileSync(new URL("../../../db/schema.sql", import.meta.url), "utf8");
  await sql.begin(async tx => {
    await tx`SELECT pg_advisory_xact_lock(hashtextextended('h402:schema', 0))`;
    await tx.unsafe(schema);
  });
}
