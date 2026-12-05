import { describe, expect, it } from "vitest";
import { classifyUsdc } from "../packages/shared/src/usdc-moves.ts";
import { USDC } from "../packages/shared/src/pins.ts";

const me = "0.0.100", buyer = "0.0.200", fac = "0.0.300";
const tx = (payer: string, amount: number, extra: object = {}) => ({
  transaction_id: `${payer}-1-0`, result: "SUCCESS", consensus_timestamp: "1.0",
  token_transfers: [{ account: me, token_id: USDC, amount }, { account: buyer, token_id: USDC, amount: -amount }], ...extra,
});

describe("classifyUsdc", () => {
  it("settlement only when a known facilitator paid an exact two-party transfer", () => {
    expect(classifyUsdc(tx(fac, 5), me, new Set([fac]))).toMatchObject({ net: 5n, counterparty: buyer, settlement: true, unknownFeePayer: false });
    expect(classifyUsdc(tx(fac, 5), me, new Set())).toMatchObject({ settlement: false, unknownFeePayer: true });
    expect(classifyUsdc(tx(buyer, 5), me, new Set())).toMatchObject({ settlement: false, unknownFeePayer: false }); // direct top-up
  });
  it("missing fee and failed transactions do not throw", () => {
    expect(classifyUsdc(tx(me, -5, { charged_tx_fee: null }), me, new Set()).feeTinybar).toBe(0n);
    expect(classifyUsdc(tx(me, -5, { result: "FAIL", charged_tx_fee: 7 }), me, new Set())).toMatchObject({ net: 0n, feeTinybar: 7n });
  });
});
