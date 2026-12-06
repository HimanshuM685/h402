import { describe, expect, it, vi } from "vitest";
import { planCalls } from "../apps/report-agent/src/budget.ts";
import { INFERENCE_RESERVE_USD, PRICES, packEndpoints, routePlans, type Kind } from "../apps/pack-agent/src/config.ts";
import { publicBooks } from "../apps/pack-agent/src/books.ts";
import {
  checkAudit, checkBrief, checkSpec, runAudit, runBrief, runSpec, supplierCanExtract, type PackDeps,
} from "../apps/pack-agent/src/pipeline.ts";

const PACK = "0.0.7000001";
const receipt = (amountUsd: number) => ({ amountUsd, transactionId: "0.0.1@1700000000.000000001", hashscanUrl: "https://hashscan.io/testnet/transaction/x" });
const prose = "Plenty of readable prose about the pair, the Uniswap pool, fees and routing. ".repeat(4);
const chatFn = vi.fn(async () => ({ text: "Brief [1].", model: "m", promptTokens: 10, completionTokens: 5, costUsd: 0.001 }));

/** Fake market: records steps, answers per step, charges each endpoint's max price. */
function market(answers: Partial<Record<string, (input: any) => unknown>>) {
  const steps: string[] = [], inputs: Record<string, any> = {};
  const e = packEndpoints();
  const price: Record<string, number> = {
    quote: e.quote.maxPriceUsd, search: e.search.maxPriceUsd, fetch: e.fetch.maxPriceUsd, browser: e.browser.maxPriceUsd,
    extract: e.extract.maxPriceUsd, statement: e.kashf.maxPriceUsd,
  };
  const marketBuy = vi.fn(async (args: any) => {
    const step = String(args.idempotencyKey).split(":").pop()!;
    steps.push(step);
    inputs[step] = args.input;
    const answer = answers[step];
    if (!answer) throw new Error(`${step} down`);
    return { result: answer(args.input), receipt: receipt(price[step]) };
  });
  const saved: any[] = [];
  const deps: PackDeps = { marketBuy, accountId: PACK, chatFn, save: async b => void saved.push(b) };
  return { steps, inputs, deps, saved };
}

describe("pack budgets", () => {
  it.each(["brief", "spec", "audit"] as Kind[])("%s stays profitable on its typical and worst planned path", kind => {
    const budget = +(PRICES[kind] - INFERENCE_RESERVE_USD).toFixed(6);
    const { typical, worst } = routePlans()[kind];
    for (const path of [typical, worst]) {
      const { plannedSpendUsd, skipped } = planCalls(budget, path);
      expect(skipped).toEqual([]);
      expect(plannedSpendUsd).toBeLessThan(budget);
    }
  });
});

describe("POST /brief", () => {
  const input = checkBrief({ tokenIn: "ETH", tokenOut: "USDC", amount: "1000000000000000000", question: "What is the price of 1 ETH in USDC?" });

  it("buys the quote first, then search and fetch", async () => {
    const m = market({
      quote: () => ({ chain: "base", amountOut: "3500000000", appUrl: "https://app.uniswap.org/swap" }),
      search: () => ({ results: [{ url: "https://a.example/eth", title: "ETH", snippet: "s" }] }),
      fetch: () => ({ results: [{ url: "https://a.example/eth", text: prose }] }),
    });
    const r = await runBrief(input, "pk-1", m.deps);
    expect(m.steps).toEqual(["quote", "search", "fetch"]);
    expect(m.inputs.quote).toEqual({ tokenIn: "ETH", tokenOut: "USDC", amount: "1000000000000000000" });
    expect(r.books.inputCostUsd).toBe(0.035);
    expect(r.books.marginUsd).toBeGreaterThan(0);
    expect(r.books).not.toHaveProperty("paymentKey");
    expect(m.saved[0]).toMatchObject({ kind: "brief", paymentKey: "pk-1" });
  });

  it("fails the job when the quote fails, before buying anything else", async () => {
    const m = market({ search: () => ({ results: [] }) });
    await expect(runBrief(input, "pk-2", m.deps)).rejects.toThrow("quote down");
    expect(m.steps).toEqual(["quote"]);
    expect(m.saved).toEqual([]);
  });

  it("uses the browser only after a JS-shell fetch", async () => {
    const m = market({
      quote: () => ({}),
      search: () => ({ results: [{ url: "https://spa.example/", snippet: "s" }] }),
      fetch: () => ({ results: [{ url: "https://spa.example/", text: '<div id="root"></div>' }] }),
      browser: () => ({ text: prose }),
    });
    await runBrief(input, "pk-3", m.deps);
    expect(m.steps).toEqual(["quote", "search", "fetch", "browser"]);
  });

  it("rejects a bad pair before payment is claimed", () => {
    expect(() => checkBrief({ tokenIn: "ETH", tokenOut: "USDC" })).toThrow(/amount/);
  });
});

describe("POST /spec", () => {
  const extract = () => ({ source: "https://docs.hedera.com/x", fields: { requirements: [{ level: "MUST", text: "t" }] } });

  it("searches the corpus, then extracts the top hit", async () => {
    const m = market({ search: () => ({ passages: [{ id: "corpus:12", source: "https://docs.hedera.com/x", heading: "h" }] }), extract });
    const r = await runSpec(checkSpec({ query: "facilitator exact scheme", schemaId: "requirements" }), "pk-4", m.deps);
    expect(m.steps).toEqual(["search", "extract"]);
    expect(m.inputs.extract).toEqual({ documentRef: "corpus:12", schemaId: "requirements" });
    expect(r.sources[0].id).toBe("corpus:12");
    expect(r.books.inputCostUsd).toBe(0.02);
  });

  it("sends allowlisted URLs straight to the supplier", async () => {
    const m = market({ extract });
    await runSpec(checkSpec({ documentRef: "https://docs.hedera.com/hedera/x402" }), "pk-5", m.deps);
    expect(m.steps).toEqual(["extract"]);
  });

  it("fetches other URLs and extracts locally", async () => {
    const chat = vi.fn(async () => ({ text: '{"title":"t","keyPoints":[],"summary":"s"}', model: "m", promptTokens: 1, completionTokens: 1, costUsd: 0 }));
    const m = market({ fetch: () => ({ results: [{ url: "https://x402.org/spec", text: prose }] }) });
    const r = await runSpec(checkSpec({ documentRef: "https://x402.org/spec" }), "pk-6", { ...m.deps, chatFn: chat });
    expect(m.steps).toEqual(["fetch"]);
    expect(r.fields).toEqual({ title: "t", keyPoints: [], summary: "s" });
    expect(supplierCanExtract("https://raw.githubusercontent.com/a/b")).toBe(true);
    expect(supplierCanExtract("https://x402.org/spec")).toBe(false);
  });
});

describe("POST /audit", () => {
  it("buys Kashf for the pack's own account only, whatever the body says", async () => {
    const input = checkAudit({ account: "0.0.999", from: "2026-12-01T00:00:00Z", to: "2026-12-06T15:00:00Z" });
    expect(input).not.toHaveProperty("account");
    const m = market({
      statement: () => ({ note: "Statement for 0.0.7000001", links: { page: "https://kashf.dev/?account=0.0.7000001" } }),
      search: () => ({ results: [] }),
      fetch: () => ({ results: [{ url: "https://kashf.dev/", text: prose }] }),
    });
    const r = await runAudit(input, "pk-7", m.deps);
    expect(m.steps).toEqual(["statement", "search", "fetch"]);
    expect(m.inputs.statement).toEqual({ account: PACK, from: "2026-12-01T00:00:00.000Z", to: "2026-12-06T15:00:00.000Z", network: "testnet" });
    expect(r.account).toBe(PACK);
    expect(r.books.inputCostUsd).toBe(0.125);
  });

  it("fails the job when Kashf fails", async () => {
    const m = market({ search: () => ({ results: [] }) });
    await expect(runAudit(checkAudit({}), "pk-8", m.deps)).rejects.toThrow("statement down");
    expect(m.steps).toEqual(["statement"]);
  });

  it("defaults to the last 7 days", () => {
    const now = Date.parse("2026-12-06T00:00:00Z");
    expect(checkAudit({}, now)).toEqual({ from: "2026-11-29T00:00:00.000Z", to: "2026-12-06T00:00:00.000Z" });
  });
});

it("public books drop paymentKey and keep kind", () => {
  const out = publicBooks({ jobId: "j", paymentKey: "secret", topic: "t", revenueUsd: 0.08, inputs: [], inputCostUsd: 0, inferenceUsd: 0, inference: null, marginUsd: 0.08, kind: "brief" }, "2026-12-06T00:00:00Z");
  expect(out).not.toHaveProperty("paymentKey");
  expect(out).toMatchObject({ kind: "brief", createdAt: "2026-12-06T00:00:00.000Z" });
});
