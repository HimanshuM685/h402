import { describe, expect, it } from "vitest";
import { buildPlan, jobBudgetUsd, planCalls, remainingAfter } from "../apps/report-agent/src/budget.ts";

describe("package agent budget", () => {
  it("holds inference out of the job input budget", () => {
    expect(jobBudgetUsd(0.10, 0.005)).toBe(0.095);
    expect(() => jobBudgetUsd(0.01, 0.01)).toThrow(/empty/);
  });

  it("requires search+fetch to fit and skips browser when it would overflow", () => {
    const { calls, skipped, plannedSpendUsd } = planCalls(0.04, [
      { id: "search", maxPriceUsd: 0.01, required: true },
      { id: "fetch", maxPriceUsd: 0.015, required: true },
      { id: "browser", maxPriceUsd: 0.03, required: false },
    ]);
    expect(calls.map(c => c.id)).toEqual(["search", "fetch"]);
    expect(skipped.map(c => c.id)).toEqual(["browser"]);
    expect(plannedSpendUsd).toBe(0.025);
  });

  it("fails before any payment when a required call does not fit", () => {
    expect(() => planCalls(0.02, [
      { id: "search", maxPriceUsd: 0.01, required: true },
      { id: "fetch", maxPriceUsd: 0.015, required: true },
    ])).toThrow(/fetch/);
  });

  it("tracks remaining spend after actual charges", () => {
    expect(remainingAfter(0.095, 0.025)).toBe(0.07);
    expect(() => remainingAfter(0.02, 0.025)).toThrow(/exceeded/);
  });

  it("builds a profitable default plan under $0.10 revenue", () => {
    const plan = buildPlan({
      revenueUsd: 0.10,
      inferenceReserveUsd: 0.005,
      candidates: [
        { id: "search", maxPriceUsd: 0.01, required: true },
        { id: "fetch", maxPriceUsd: 0.015, required: true },
        { id: "browser", maxPriceUsd: 0.03, required: false },
      ],
    });
    expect(plan.jobBudgetUsd).toBe(0.095);
    expect(plan.calls.map(c => c.id)).toEqual(["search", "fetch", "browser"]);
    expect(plan.plannedSpendUsd).toBe(0.055);
    expect(plan.remainingUsd).toBe(0.04);
  });

  it("still fits an optional $0.01 Uniswap quote after every other input", () => {
    const plan = buildPlan({
      revenueUsd: 0.10,
      inferenceReserveUsd: 0.005,
      candidates: [
        { id: "search", maxPriceUsd: 0.01, required: true },
        { id: "fetch", maxPriceUsd: 0.015, required: true },
        { id: "browser", maxPriceUsd: 0.03, required: false },
        { id: "quote", maxPriceUsd: 0.01, required: false },
      ],
    });
    expect(plan.calls.map(c => c.id)).toEqual(["search", "fetch", "browser", "quote"]);
    expect(plan.plannedSpendUsd).toBe(0.065);
    expect(plan.remainingUsd).toBe(0.03);
  });
});
