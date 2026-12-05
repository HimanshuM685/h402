import { describe, expect, it } from "vitest";
import { hashDomain, keccak256, toHex } from "viem";
import { generatePrivateKey } from "viem/accounts";
import { decodeAccounts, encodeAccounts, proofKey, signConsent, verifyConsent } from "../packages/shared/src/ensip28.ts";

const name = "report.parent.eth", now = 1_800_000_000;
const noCode = async () => false;

describe("ENSIP-28 consent", () => {
  it("uses the spec's type hash and domain", () => {
    expect(keccak256(toHex("Consent(bytes32 node,uint256 accountChainId,address account,uint256 expiresAt)")))
      .toBe("0x8dff32c14409d396587044aa7663b77f60b1d374ec13710f3f0acdc3a810a94d");
    expect(hashDomain({ domain: { name: "ENS Name Owned Accounts", version: "1", chainId: 11155111 },
      types: { EIP712Domain: [{ name: "name", type: "string" }, { name: "version", type: "string" }, { name: "chainId", type: "uint256" }] } }))
      .toBe("0x0e8de794261382cbb6e04b05bebc36d7e32e3461ee7f992d81fb7236a1419cd6");
  });

  it("verifies a proof and rejects bad, expired, too-far and contract cases", async () => {
    const key = generatePrivateKey();
    const { account, proof } = await signConsent(key, name, 296, BigInt(now + 90 * 86400), 11155111);
    const base = { name, accountChainId: 296, account, proof, recordsChainId: 11155111, hasCode: noCode, now };
    expect((await verifyConsent(base)).consent).toBe("valid");
    expect((await verifyConsent({ ...base, name: "other.parent.eth" })).consent).toBe("bad-signature");
    expect((await verifyConsent({ ...base, recordsChainId: 1 })).consent).toBe("bad-signature");
    expect((await verifyConsent({ ...base, now: now + 91 * 86400 })).consent).toBe("expired");
    expect((await verifyConsent({ ...base, proof: null })).consent).toBe("missing");
    expect((await verifyConsent({ ...base, hasCode: async () => true })).consent).toBe("contract-unsupported");
    const far = await signConsent(key, name, 296, BigInt(now + 3 * 365 * 86400), 11155111);
    expect((await verifyConsent({ ...base, proof: far.proof })).consent).toBe("expired");
    expect(proofKey(296, account)).toBe(`accounts[296][${account.toLowerCase()}]`);
  });

  it("round-trips the accounts list", () => {
    const a = ["0xd92b1b95102ae8c60a63e2056ae471a50a5008d5", "0x4a6c6dfa5ec808dd8c7726c21620afa96cf8c83e"];
    expect(decodeAccounts(encodeAccounts(a)).map(x => x.toLowerCase())).toEqual(a);
  });
});
