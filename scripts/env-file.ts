// .env read/update helpers (no side effects). Parsing is Node's own, same rules as --env-file.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { parseEnv } from "node:util";

export const readEnvFile = (path = ".env"): Record<string, string> =>
  existsSync(path) ? (parseEnv(readFileSync(path, "utf8")) as Record<string, string>) : {};

/** Set keys in .env: replace an existing KEY= line in place, append otherwise. */
export function upsertEnv(path: string, values: Record<string, string>) {
  const lines = existsSync(path) ? readFileSync(path, "utf8").replace(/\n+$/, "").split("\n") : [];
  for (const [k, v] of Object.entries(values)) {
    const i = lines.findIndex(l => new RegExp(`^\\s*(export\\s+)?${k}\\s*=`).test(l));
    if (i >= 0) lines[i] = `${k}=${v}`;
    else lines.push(`${k}=${v}`);
  }
  writeFileSync(path, `${lines.join("\n")}\n`);
}
