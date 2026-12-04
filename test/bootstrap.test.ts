import { describe, it, expect } from "vitest";
import { parseEnv } from "../scripts/bootstrap.ts";

describe("parseEnv", () => {
  it("reads KEY=value, strips quotes, skips comments and empty values", () => {
    expect(parseEnv(`# c\nDOMAIN="h402.example.com"\nOPERATOR_ID=0.0.5 \nEMPTY=\n  KEY = 'v=1'\nlower=x`))
      .toEqual({ DOMAIN: "h402.example.com", OPERATOR_ID: "0.0.5", KEY: "v=1" });
  });
});
