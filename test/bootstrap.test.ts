import { describe, it, expect } from "vitest";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readEnvFile, upsertEnv } from "../scripts/env-file.ts";

describe("env-file", () => {
  const file = () => join(mkdtempSync(join(tmpdir(), "h402-")), ".env");

  it("reads values without inline comments (shipped .env.example)", () => {
    const env = readEnvFile(fileURLToPath(new URL("../.env.example", import.meta.url)));
    expect(env.DOMAIN).toBe("h402.example.com");
    expect(env.OPERATOR_KEY).toBe("");
  });

  it("strips inline comments a user might add", () => {
    const p = file();
    writeFileSync(p, "DOMAIN=x.com   # mine\nOPERATOR_ID=0.0.5 # portal\n");
    expect(readEnvFile(p)).toMatchObject({ DOMAIN: "x.com", OPERATOR_ID: "0.0.5" });
  });

  it("upsert replaces in place and appends new keys, no duplicates", () => {
    const p = file();
    writeFileSync(p, "# head\nA=1\nB=old\n");
    upsertEnv(p, { B: "new", C: "3" });
    upsertEnv(p, { C: "4" });
    expect(readFileSync(p, "utf8")).toBe("# head\nA=1\nB=new\nC=4\n");
  });
});
