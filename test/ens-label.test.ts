import { describe, expect, it } from "vitest";
import { domainLabel, labelCandidates } from "../apps/market/src/ens-agents.ts";

describe("ENS label from the merchant's domain", () => {
  it.each([
    ["https://tinyx402.007575.xyz/search", "tinyx402"],
    ["https://api.tendrilhq.com/v1", "tendrilhq"],
    ["https://www.acme.io", "acme"],
    ["https://api.testnet.kashf.dev/x", "kashf"],
    ["https://staging.api.tendrilhq.com", "tendrilhq"],
    ["https://foo.vercel.app/x", "foo"],
    ["https://my_shop.example.com", "my-shop"],
    ["https://127.0.0.1:4000/x", null],
    ["http://localhost:3000", null],
    ["https://api.h402.dev", null], // h402 is reserved
    ["https://ab.io", null], // too short
    ["https://gateway.acme.com/x", "acme"],
    ["https://x402.acme.com", "acme"],
    ["https://eu.api.acme.com", "acme"],
    ["https://us-east-1.acme.com", "acme"],
    ["https://v2.acme.com", "acme"],
  ])("%s -> %s", (url, label) => expect(domainLabel(url)).toBe(label));
  it("trims long hosts to 32", () => expect(domainLabel(`https://${"a".repeat(40)}.com`)).toBe("a".repeat(32)));
  it("closest first, then the next host label, then the service name", () => {
    expect(labelCandidates("https://tinyx402.007575.xyz/r", "Knowledge Search")).toEqual(["tinyx402", "tinyx402-007575", "knowledge-search"]);
    expect(labelCandidates("https://tendrilhq.com", "Tendril")).toEqual(["tendrilhq", "tendril"]);
    expect(labelCandidates("https://127.0.0.1/x", "Echo API")).toEqual(["echo-api"]);
  });
});
