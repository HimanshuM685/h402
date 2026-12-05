import { describe, it, expect } from "vitest";
import { PrivateKey } from "@hiero-ledger/sdk";
import { checkQuote, checkSigned } from "../apps/market/src/policy.ts";
import { httpClientFor, signQuote, type Quote } from "../packages/shared/src/x402buy.ts";
import { NETWORK, USDC } from "../packages/shared/src/pins.ts";

const FP = "0.0.9510357";
const base = { scheme: "exact", network: NETWORK, asset: USDC, amount: "2000", payTo: "0.0.2002", maxTimeoutSeconds: 300, extra: { feePayer: FP } };
const quote = (over: Record<string, unknown> = {}) =>
  ({ x402Version: 2, resource: { url: "http://x/r" }, accepts: [{ ...base, ...over }] }) as unknown as Quote;
const listing = { payTo: "0.0.2002", priceAtomic: 2000n };
const fps = new Set([FP]);

describe("checkQuote", () => {
  it("accepts the pinned quote", () => expect(checkQuote(quote(), listing, 10_000n, fps).amount).toBe("2000"));
  it.each([
    [{ network: "hedera:mainnet" }, "no_option"],
    [{ asset: "0.0.1234" }, "no_option"],
    [{ payTo: "0.0.666" }, "bad_payee"],
    [{ amount: "2001" }, "over_price"],
    [{ extra: { feePayer: "0.0.1" } }, "bad_fee_payer"],
    [{ extra: { feePayer: FP, assetTransferMethod: "transferExecutor" } }, "bad_method"],
  ])("rejects %j", (over, code) => expect(() => checkQuote(quote(over), listing, 10_000n, fps)).toThrow(expect.objectContaining({ code })));
  it("respects max_price below listing price", () =>
    expect(() => checkQuote(quote(), listing, 1999n, fps)).toThrow(expect.objectContaining({ code: "over_price" })));
  it("over_price says which limit was hit, in USD", () => {
    expect(() => checkQuote(quote(), listing, 1999n, fps)).toThrow(/above your max_price of 0\.001999 USD/);
    expect(() => checkQuote(quote({ amount: "2001" }), listing, 10_000n, fps)).toThrow(/merchant now asks 0\.002001 USD, more than the listed/);
  });
});

describe("checkSigned", () => {
  it("accepts the real signed transfer and returns its tx id", async () => {
    const http = httpClientFor("0.0.1001", PrivateKey.generateECDSA());
    const q = quote();
    const signed = await signQuote(http, q, q.accepts[0]);
    expect(checkSigned(signed, "0.0.1001", q.accepts[0])).toMatch(/^0\.0\.9510357@\d+\.\d+$/);
  });
  it("rejects a transfer that does not match the quote", async () => {
    const http = httpClientFor("0.0.1001", PrivateKey.generateECDSA());
    const q = quote();
    const signed = await signQuote(http, q, q.accepts[0]);
    expect(() => checkSigned(signed, "0.0.1001", { ...q.accepts[0], amount: "1" })).toThrow(/match|unexpected/);
  });
});
