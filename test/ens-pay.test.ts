import { describe, expect, it } from "vitest";
import type { AgentView } from "../packages/shared/src/ens.ts";
import { resolveService, type ServiceDeps } from "../apps/market/src/ens-agents.ts";

const context = (...urls: string[]) => "# s\n```json\n" + JSON.stringify({ routes: urls.map(url => ({ method: "POST", url })) }) + "\n```\n";
const both = context("https://s.example/search", "https://s.example/extract");
const agent = (over: Partial<AgentView> = {}, status = "active", ctx = both): AgentView => ({
  name: "supplier.parent.eth", node: "0x00", alias: "0xabc", accountId: "0.0.11734922",
  records: { context: ctx, endpoints: { mcp: null, web: null, a2a: null }, status, priceUsd: null },
  paymentPreference: { raw: null, entries: null, usdcHederaTestnet: true }, accounts: [], registry: null,
  checks: { forward: true, mirror: true, consent: true, registry: true, payment: true }, verified: true, incomplete: false, warnings: [], chainId: 11155111, ...over,
});
const deps = (a: AgentView, routes = [{ id: "1", method: "POST", url: "https://s.example/search" }, { id: "2", method: "POST", url: "https://s.example/extract" }]): ServiceDeps => ({
  resolve: async () => a, routes: async () => routes,
});

describe("pay by ENS name", () => {
  it("passes a serviceId through without reading the chain", async () => {
    expect(await resolveService("7", undefined, deps(agent({ checks: { forward: false } as any })))).toEqual({ serviceId: "7" });
  });
  it("maps a verified, active name and path to the listing paid to its account", async () => {
    expect(await resolveService("Supplier.Parent.eth", "/extract", deps(agent()))).toEqual({ serviceId: "2", ensName: "supplier.parent.eth" });
    expect(await resolveService("supplier.parent.eth", undefined, deps(agent({}, "active", context("https://s.example/only")), [{ id: "3", method: "POST", url: "https://s.example/only" }])))
      .toEqual({ serviceId: "3", ensName: "supplier.parent.eth" });
  });
  it("refuses unverified, inactive, or ambiguous names before any payment", async () => {
    const consentless = agent({ checks: { forward: true, mirror: true, consent: false, registry: false, payment: true }, verified: false });
    await expect(resolveService("supplier.parent.eth", "/search", deps(consentless))).rejects.toMatchObject({ code: "ens_unverified" });
    await expect(resolveService("supplier.parent.eth", "/search", deps(agent({}, "paused")))).rejects.toMatchObject({ code: "ens_inactive" });
    await expect(resolveService("supplier.parent.eth", undefined, deps(agent()))).rejects.toThrow(/lists 2 routes; name one/);
    await expect(resolveService("supplier.parent.eth", "/nope", deps(agent()))).rejects.toThrow(/does not list \/nope/);
    await expect(resolveService("supplier.parent.eth", "/search", deps(agent(), []))).rejects.toThrow(/not an active h402 listing/);
    await expect(resolveService("a..eth", "/search", deps(agent()))).rejects.toMatchObject({ code: "bad_input" });
  });
  it("uses only routes the name publishes, not another merchant's listing quoting the same payee", async () => {
    // deps.routes is already limited to the name's merchant; a stranger's URL that is not in agent-context is never picked.
    const onlySearch = agent({}, "active", context("https://s.example/search"));
    await expect(resolveService("supplier.parent.eth", "/extract", deps(onlySearch, [{ id: "9", method: "POST", url: "https://s.example/extract" }])))
      .rejects.toThrow(/does not list \/extract/);
  });
  it("says the chain was unreachable instead of calling the name unverified", async () => {
    const down = agent({ checks: { forward: false, mirror: false, consent: false, registry: false, payment: false }, alias: null, warnings: ["address (Hedera): timeout"] });
    await expect(resolveService("supplier.parent.eth", "/search", deps(down))).rejects.toMatchObject({ code: "ens_unavailable" });
  });
});

describe("merchant ENS consent", () => {
  it("accepts only the payee's own signature", async () => {
    const { signConsent, verifyConsent } = await import("../packages/shared/src/ensip28.ts");
    const { privateKeyToAccount } = await import("viem/accounts");
    const payee = "0x" + "11".repeat(32) as `0x${string}`, stranger = "0x" + "22".repeat(32) as `0x${string}`;
    const exp = BigInt(Math.floor(Date.now() / 1000) + 86400);
    const alias = privateKeyToAccount(payee).address;
    const check = async (key: `0x${string}`) => (await verifyConsent({ name: "jokes.parent.eth", accountChainId: 296, account: alias,
      proof: (await signConsent(key, "jokes.parent.eth", 296, exp, 11155111)).proof, recordsChainId: 11155111, hasCode: async () => false })).consent;
    expect(await check(payee)).toBe("valid");
    expect(await check(stranger)).toBe("bad-signature");
  });
});

describe("merchant ENS label", () => {
  it("accepts plain labels and refuses malformed or reserved ones", async () => {
    const { checkLabel } = await import("../apps/market/src/ens-agents.ts");
    expect(checkLabel("jokes")).toBeNull();
    expect(checkLabel("my-shop-2")).toBeNull();
    for (const bad of ["ab", "-x1", "x1-", "Report", "a.b", "a".repeat(33), "with space"]) expect(checkLabel(bad), bad).toMatch(/3-32/);
    expect(checkLabel("supplier")).toMatch(/reserved/);
  });
});
