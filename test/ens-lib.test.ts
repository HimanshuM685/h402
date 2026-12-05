import { afterEach, describe, expect, it, vi } from "vitest";
import { generatePrivateKey } from "viem/accounts";
import { type Readers, HEDERA_COIN_TYPE, resolveAgent, resolveAgentCached } from "../packages/shared/src/ens.ts";
import { encodeEntry, hederaLongZero, registryKey } from "../packages/shared/src/erc7930.ts";
import { accountsKey, encodeAccounts, proofKey, signConsent } from "../packages/shared/src/ensip28.ts";
import { payToFromEvm } from "../packages/shared/src/mirror.ts";

const NAME = "report.parent.eth"; // fixture; the RPC is mocked
const PREF = encodeEntry(296, hederaLongZero("0.0.429274"));

async function fixture(over: Partial<Readers> = {}, expiresIn = 90 * 86400, signName = NAME) {
  const { account, proof } = await signConsent(generatePrivateKey(), signName, 296, BigInt(Math.floor(Date.now() / 1000) + expiresIn), 11155111);
  const alias = account.toLowerCase();
  const text: Record<string, string> = {
    "agent-context": "Writes reports", "agent-endpoint[mcp]": "https://api.example/mcp/public", "com.h402.status": "active",
    [registryKey(11155111, "0x8004A818BFB912233c491871b3d84c89A494BD9e", 7)]: "1",
  };
  const data: Record<string, `0x${string}`> = { "payment-preference": PREF, [accountsKey(296)]: encodeAccounts([alias]), [proofKey(296, alias)]: proof };
  const r: Readers = {
    text: async (_n, k) => text[k] ?? null,
    addr: async (_n, coin) => coin === HEDERA_COIN_TYPE || coin === 60 ? alias : null,
    data: async (_n, k) => data[k] ?? null,
    payTo: async () => ({ accountId: "0.0.11734926", warnings: [] }),
    hasCode: async () => false,
    registryNames: async () => [NAME],
    ...over,
  };
  return { r, alias, data };
}

afterEach(() => vi.unstubAllGlobals());

describe("resolveAgent", () => {
  it("verifies a fully set-up name", async () => {
    const { r, alias } = await fixture();
    const a = await resolveAgent(NAME, { agentId: "7" }, r);
    expect(a).toMatchObject({ alias, accountId: "0.0.11734926", verified: true,
      checks: { forward: true, mirror: true, consent: true, registry: true, payment: true }, records: { status: "active" } });
  });
  it("name does not resolve: unverified, no account", async () => {
    const { r } = await fixture({ addr: async () => null });
    const a = await resolveAgent(NAME, {}, r);
    expect(a).toMatchObject({ alias: null, accountId: null, verified: false });
  });
  it("alias unknown to the mirror (404)", async () => {
    const { r } = await fixture({ payTo: async () => undefined });
    const a = await resolveAgent(NAME, {}, r);
    expect(a.checks.mirror).toBe(false);
    expect(a.warnings).toContain("no Hedera account has this EVM alias");
  });
  it("mirror timeout is a warning, not a crash", async () => {
    const { r } = await fixture({ payTo: () => Promise.reject(new Error("The operation was aborted due to timeout")) });
    const a = await resolveAgent(NAME, {}, r);
    expect(a.verified).toBe(false);
    expect(a.warnings.join()).toMatch(/mirror: .*timeout/);
  });
  it("consent lookup failing (RPC down) is incomplete, not a final unverified", async () => {
    const { r } = await fixture({ data: () => Promise.reject(new Error("HTTP request failed: 429")) });
    const a = await resolveAgent(NAME, {}, r);
    expect(a).toMatchObject({ verified: false, incomplete: true });
    expect((await resolveAgent(NAME, {}, (await fixture()).r)).incomplete).toBe(false);
  });
  it("bad signature (signed for another name) and expired proof", async () => {
    expect((await resolveAgent(NAME, {}, (await fixture({}, 90 * 86400, "other.parent.eth")).r)).accounts[0].consent).toBe("bad-signature");
    expect((await resolveAgent(NAME, {}, (await fixture({}, -60)).r)).accounts[0].consent).toBe("expired");
  });
  it("malformed payment-preference is ignored as a whole", async () => {
    const { r, data } = await fixture();
    data["payment-preference"] = `${PREF}0001` as any;
    const a = await resolveAgent(NAME, {}, r);
    expect(a.paymentPreference).toMatchObject({ entries: null, usdcHederaTestnet: false });
    expect(a.verified).toBe(true); // payment is its own badge
  });
  it("caches hits", async () => {
    const { r } = await fixture();
    const spy = vi.fn(r.text);
    const rr = { ...r, text: spy };
    await resolveAgentCached("cache.parent.eth", {}, rr);
    const n = spy.mock.calls.length;
    await resolveAgentCached("cache.parent.eth", {}, rr);
    expect(spy.mock.calls.length).toBe(n);
    await resolveAgentCached("cache.parent.eth", { fresh: true }, rr);
    expect(spy.mock.calls.length).toBe(2 * n);
  });
});

describe("payToFromEvm", () => {
  const alias = "0xd92b1b95102ae8c60a63e2056ae471a50a5008d5";
  const acct = (account: string, evm: string | null) => ({ account, evm_address: evm, key: { _type: "ECDSA_SECP256K1", key: "02ab" } });
  const mirror = (byKey: any[]) => vi.stubGlobal("fetch", vi.fn(async (u: string) =>
    new Response(JSON.stringify(u.includes("publickey") ? { accounts: byKey } : acct("0.0.11734926", alias)))));
  it("returns the account and warns when the key controls others", async () => {
    mirror([acct("0.0.11734926", alias), acct("0.0.99", null)]);
    expect(await payToFromEvm(alias)).toEqual({ accountId: "0.0.11734926", warnings: ["key also controls 0.0.99"] });
  });
  it("fails when two accounts with that key carry the alias", async () => {
    mirror([acct("0.0.11734926", alias), acct("0.0.98", alias)]);
    await expect(payToFromEvm(alias)).rejects.toThrow(/0\.0\.11734926, 0\.0\.98/);
  });
  it("404 means no alias", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 404 })));
    expect(await payToFromEvm(alias)).toBeUndefined();
  });
});

describe.skipIf(!process.env.SEPOLIA_RPC_URL)("ENSv2 Universal Resolver (live Sepolia)", () => {
  it("reaches the new Universal Resolver", async () => {
    const { ensClient } = await import("../packages/shared/src/ens.ts");
    expect(await ensClient().getEnsAddress({ name: "ur.integration-tests.eth" })).toBe("0x2222222222222222222222222222222222222222");
  }, 20_000);
});
