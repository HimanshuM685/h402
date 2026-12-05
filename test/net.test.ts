import { describe, expect, it } from "vitest";
import { assertPublicHttps } from "../apps/market/src/net.ts";

const dns = (address: string, family = address.includes(":") ? 6 : 4) => async () => [{ address, family }];

describe("assertPublicHttps", () => {
  it.each([
    "http://example.com", "https://127.0.0.1", "https://10.1.2.3", "https://169.254.169.254", "https://[::1]",
    "https://[fc00::1]", "https://[::ffff:127.0.0.1]", "https://localhost", "https://user:pw@example.com", "not a url",
  ])("rejects %s", async url => {
    await expect(assertPublicHttps(url, dns("93.184.216.34"))).rejects.toMatchObject({ status: 422 });
  });
  it.each(["127.0.0.1", "192.168.1.5", "172.20.0.1", "fe80::1"])("rejects a public name resolving to %s", async address => {
    await expect(assertPublicHttps("https://rebind.example.com", dns(address))).rejects.toMatchObject({ status: 422 });
  });
  it("rejects a name that does not resolve", async () => {
    await expect(assertPublicHttps("https://nx.example.com", async () => { throw new Error("ENOTFOUND"); })).rejects.toMatchObject({ status: 422 });
  });
  it("accepts a public https origin", async () => {
    expect((await assertPublicHttps("https://shop.example.com/x", dns("93.184.216.34"))).origin).toBe("https://shop.example.com");
  });
});
