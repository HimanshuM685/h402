import { describe, expect, it } from "vitest";
import { encodeEntry, hederaLongZero, parseEntries, registryKey } from "../packages/shared/src/erc7930.ts";

describe("ERC-7930 entries", () => {
  it("matches the ENSIP-31 spec vector (USDC on Ethereum)", () => {
    expect(encodeEntry(1, "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48")).toBe("0x00010000010114a0b86991c6218b36c1d19d4a2e9eb0ce3606eb48");
  });
  it("encodes USDC 0.0.429274 on Hedera testnet as eip155:296", () => {
    expect(hederaLongZero("0.0.429274")).toBe("0x0000000000000000000000000000000000068cDa");
    expect(encodeEntry(296, hederaLongZero("0.0.429274"))).toBe("0x00010000020128140000000000000000000000000000000000068cda");
    expect(encodeEntry(296)).toBe("0x0001000002012800"); // native HBAR: zero-length address
  });
  it("builds the ENSIP-25 key for the ERC-8004 registry on Sepolia", () => {
    expect(registryKey(11155111, "0x8004A818BFB912233c491871b3d84c89A494BD9e", 12))
      .toBe("agent-registration[0x0001000003aa36a7148004a818bfb912233c491871b3d84c89a494bd9e][12]");
    expect(() => registryKey(11155111, "0x8004A818BFB912233c491871b3d84c89A494BD9e", "1]")).toThrow();
  });
  it("parses concatenated entries and voids the record on any malformed one", () => {
    const a = encodeEntry(296, hederaLongZero("0.0.429274")), b = encodeEntry(1, "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48");
    expect(parseEntries(a + b.slice(2))).toEqual([
      { chainId: 296, address: "0x0000000000000000000000000000000000068cda" },
      { chainId: 1, address: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48" },
    ]);
    expect(parseEntries(a + b.slice(2, -2))).toBeNull(); // truncated second entry
    expect(parseEntries("0x0002" + a.slice(6))).toBeNull();  // unknown version
    expect(parseEntries("0x")).toBeNull();
  });
});
