import { describe, expect, it } from "vitest";
import { PrivateKey, Transaction } from "@hiero-ledger/sdk";
import { extractTransactionFromPayload } from "@x402/hedera";
import { buildMemo, httpClientFor, signQuote } from "../packages/shared/src/x402buy.ts";

const accept = { scheme: "exact", network: "hedera:testnet", asset: "0.0.429274", amount: "10000", payTo: "0.0.7007",
  maxTimeoutSeconds: 60, extra: { feePayer: "0.0.11722455" } } as any;
const quote = { x402Version: 2, resource: { url: "https://x.example/report" }, accepts: [accept] } as any;

describe("payment memo", () => {
  it("formats and caps at 100 bytes without cutting the prefix", () => {
    expect(buildMemo("/report", "report.parent.eth")).toBe("x402v2|h402|/report|ens=report.parent.eth");
    const long = buildMemo("/" + "p".repeat(200), "n".repeat(120));
    expect(Buffer.byteLength(long)).toBeLessThanOrEqual(100);
    expect(long.startsWith("x402v2|h402|/pp")).toBe(true);
  });

  it("puts the memo on the signed transfer and keeps the same transfers", async () => {
    const key = PrivateKey.generateECDSA();
    const tagged = await signQuote(httpClientFor("0.0.1234", key, buildMemo("/report")), quote, accept);
    const plain = await signQuote(httpClientFor("0.0.1234", key), quote, accept);
    const tx = Transaction.fromBytes(Buffer.from(extractTransactionFromPayload(tagged.payload.payload as any), "base64"));
    expect(tx.transactionMemo).toBe("x402v2|h402|/report");
    const { transactionId: _a, ...same } = tagged.tx as any, { transactionId: _b, ...upstream } = plain.tx as any;
    expect(same).toEqual(upstream); // same shape the facilitator already accepts from @x402/hedera
  });
});
