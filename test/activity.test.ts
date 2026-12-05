import { describe, expect, it } from "vitest";
import { summarize, type LogRow } from "../apps/h402-frontend/lib/activity.ts";

const row = (payer: string, amount: string, ok = true): LogRow => ({
  created_at: "2026-12-04T21:43:31.227Z", ok, kind: "settle", payer, pay_to: "0.0.11734926", amount,
  resource: "https://report.h402.example/report", tx_hash: `0.0.1@${payer}.${amount}`, txUrl: `https://hashscan.io/testnet/transaction/${payer}-${amount}`,
});

describe("live activity", () => {
  it("labels own payers and keeps their spend out of outside revenue", () => {
    const elsewhere = { ...row("0.0.97", "10000"), pay_to: "0.0.555" }; // another merchant on the shared facilitator
    const a = summarize([row("0.0.11734927", "50000"), row("0.0.99", "10000"), row("0.0.98", "10000", false), elsewhere], new Set(["0.0.11734927", "0.0.11734926"]));
    expect(a.count).toBe(2);
    expect(a.revenueOursUsd).toBe(0.05);
    expect(a.revenueOutsideUsd).toBe(0.01);
    expect(a.settlements.map(s => s.label)).toEqual(["ours", "outside"]);
    expect(a.settlements[0].endpoint).toBe("report/report");
  });
});
