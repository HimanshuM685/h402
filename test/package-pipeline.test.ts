import { describe, expect, it, vi } from "vitest";
import { runPackageJob } from "../apps/report-agent/src/pipeline.ts";
import type { SupplierEndpoint } from "../apps/report-agent/src/config.ts";

const suppliers: SupplierEndpoint[] = [
  { id: "search", url: "https://tiny.example/search", method: "GET", maxPriceUsd: 0.01, required: true },
  { id: "fetch", url: "https://tiny.example/fetch", method: "POST", maxPriceUsd: 0.015, required: true },
  { id: "browser", url: "https://tiny.example/browser", method: "POST", maxPriceUsd: 0.03, required: false },
];

const withQuote: SupplierEndpoint[] = [
  ...suppliers,
  { id: "quote", url: "https://quote.example/quote", method: "POST", maxPriceUsd: 0.01, required: false },
];

// search + fetch succeed; quote answers per `quote`.
const buyWith = (steps: string[], inputs: any[], quote: () => any) => vi.fn(async (args: any) => {
  const step = String(args.idempotencyKey).split(":").pop()!;
  steps.push(step);
  inputs.push(args.input);
  if (step === "search") return {
    result: { results: [{ title: "ETH", url: "https://docs.example/eth", snippet: "ETH trades against USDC." }] },
    receipt: { amountUsd: 0.01, transactionId: "0.0.1@1", hashscanUrl: "https://hashscan.io/t/1" },
  };
  if (step === "fetch") return {
    result: { results: [{ url: "https://docs.example/eth", text: "ETH and USDC trade on Uniswap pools on Base with deep liquidity. ".repeat(4) }] },
    receipt: { amountUsd: 0.015, transactionId: "0.0.1@2", hashscanUrl: "https://hashscan.io/t/2" },
  };
  return quote();
});

const chatFn = async () => ({
  text: "Brief. [1]\n\nSources:\n[1] https://ex.ample",
  model: "test", promptTokens: 10, completionTokens: 20, costUsd: 0.001,
});

describe("package pipeline", () => {
  it("pays search then fetch, skips browser when fetch succeeds with prose", async () => {
    const calls: string[] = [];
    const marketBuy = vi.fn(async (args: any) => {
      calls.push(args.url ?? args.serviceId);
      if (String(args.url).endsWith("/search") || args.idempotencyKey?.includes("search")) {
        return {
          result: { results: [{ title: "Hedera", url: "https://docs.hedera.com/x402", snippet: "x402 on Hedera settles USDC." }] },
          receipt: { amountUsd: 0.01, transactionId: "0.0.1@1", hashscanUrl: "https://hashscan.io/t/1", listingId: "10" },
        };
      }
      return {
        result: { results: [{ url: "https://docs.hedera.com/x402", text: "x402 on Hedera settles USDC via a facilitator fee payer. ".repeat(5) }] },
        receipt: { amountUsd: 0.015, transactionId: "0.0.1@2", hashscanUrl: "https://hashscan.io/t/2", listingId: "11" },
      };
    });
    const saved: any[] = [];
    const out = await runPackageJob("How does x402 settle on Hedera?", "pay-1", {
      marketBuy, listSuppliers: () => suppliers, chatFn, accountId: "0.0.1",
      revenueUsd: 0.10, supplyBudget: 0.095, inferenceReserveUsd: 0.005,
      save: async b => { saved.push(b); },
      logInference: async () => {},
    });
    expect(calls).toHaveLength(2);
    expect(out.pipeline.usedBrowser).toBe(false);
    expect(out.books.revenueUsd).toBe(0.1);
    expect(out.books.inputCostUsd).toBe(0.025);
    expect(out.books.marginUsd).toBe(0.074);
    expect(saved[0].inputs.map((i: any) => i.step)).toEqual(["search", "fetch"]);
  });

  it("calls browser only when fetch fails and budget still fits", async () => {
    const steps: string[] = [];
    const marketBuy = vi.fn(async (args: any) => {
      const step = String(args.idempotencyKey).split(":").pop()!;
      steps.push(step);
      if (step === "search") {
        return {
          result: { results: [{ title: "App", url: "https://spa.example/", snippet: "marketing" }] },
          receipt: { amountUsd: 0.01, transactionId: "0.0.1@1", hashscanUrl: "https://hashscan.io/t/1" },
        };
      }
      if (step === "fetch") throw new Error("upstream 502");
      return {
        result: { text: "Rendered article about x402 settlement on Hedera testnet with USDC." },
        receipt: { amountUsd: 0.03, transactionId: "0.0.1@3", hashscanUrl: "https://hashscan.io/t/3" },
      };
    });
    const out = await runPackageJob("x402 settlement", "pay-2", {
      marketBuy, listSuppliers: () => suppliers, chatFn, accountId: "0.0.1",
      revenueUsd: 0.10, supplyBudget: 0.095, inferenceReserveUsd: 0.005,
      save: async () => {}, logInference: async () => {},
    });
    expect(steps).toEqual(["search", "fetch", "browser"]);
    expect(out.pipeline.usedBrowser).toBe(true);
    expect(out.pipeline.fetchFailed).toBe(true);
    expect(out.books.inputCostUsd).toBe(0.04);
  });

  it("refuses the job before paying when required inputs exceed the price", async () => {
    await expect(runPackageJob("too expensive path", "pay-3", {
      marketBuy: async () => { throw new Error("should not buy"); },
      listSuppliers: () => [
        { id: "search", url: "https://tiny.example/search", method: "GET", maxPriceUsd: 0.08, required: true },
        { id: "fetch", url: "https://tiny.example/fetch", method: "POST", maxPriceUsd: 0.05, required: true },
        { id: "browser", url: "https://tiny.example/browser", method: "POST", maxPriceUsd: 0.03, required: false },
      ],
      chatFn, accountId: "0.0.1",
      revenueUsd: 0.10, supplyBudget: 0.095, inferenceReserveUsd: 0.005,
      save: async () => {}, logInference: async () => {},
    })).rejects.toThrow(/does not fit|fetch/);
  });

  it("buys a Uniswap quote after search/fetch when the topic asks for a swap price", async () => {
    const steps: string[] = [], inputs: any[] = [];
    const marketBuy = buyWith(steps, inputs, () => ({
      result: { routing: "CLASSIC", chain: "base", amountIn: "1000000000000000000", amountOut: "3500000000", priceImpactPct: 0.04,
        gasFeeUSD: "0.02", routeString: "ETH --> USDC", appUrl: "https://app.uniswap.org/swap?chain=base" },
      receipt: { amountUsd: 0.01, transactionId: "0.0.1@4", hashscanUrl: "https://hashscan.io/t/4" },
    }));
    const out = await runPackageJob("What is the price of 1 ETH in USDC?", "pay-q1", {
      marketBuy, listSuppliers: () => withQuote, chatFn, accountId: "0.0.1",
      revenueUsd: 0.10, supplyBudget: 0.095, inferenceReserveUsd: 0.005,
      save: async () => {}, logInference: async () => {},
    });
    expect(steps).toEqual(["search", "fetch", "quote"]);
    expect(inputs[2]).toEqual({ chain: "base", tokenIn: "ETH", tokenOut: "USDC", amount: "1000000000000000000", type: "EXACT_INPUT" });
    expect(out.pipeline.usedQuote).toBe(true);
    expect(out.books.inputs.map(i => i.step)).toEqual(["search", "fetch", "quote"]);
    expect(out.books.inputCostUsd).toBe(0.035);
    expect(out.citations[0]).toMatchObject({ source: "https://app.uniswap.org/swap?chain=base", heading: "Uniswap quote" });
  });

  it("keeps a quote supplier pinned by listing id without a URL, and books name that listing", async () => {
    vi.stubEnv("PACKAGE_QUOTE_SERVICE_ID", "42");
    vi.stubEnv("PACKAGE_QUOTE_URL", "");
    vi.stubEnv("DOMAIN", "");
    let pinned: SupplierEndpoint[];
    try {
      const { packageSuppliers } = await import("../apps/report-agent/src/config.ts");
      pinned = packageSuppliers(); // the config output itself goes to the pipeline
      expect(pinned.find(s => s.id === "quote")).toMatchObject({ serviceId: "42", url: "" });
    } finally { vi.unstubAllEnvs(); }
    const steps: string[] = [], inputs: any[] = [];
    const marketBuy = buyWith(steps, inputs, () => ({
      result: { routing: "CLASSIC", amountOut: "1" }, // no appUrl: the citation must still be a real link
      receipt: { amountUsd: 0.01, transactionId: "0.0.1@5", hashscanUrl: "https://hashscan.io/t/5" },
    }));
    const out = await runPackageJob("What is the price of 1 ETH in USDC?", "pay-q2", {
      marketBuy, listSuppliers: () => pinned, chatFn, accountId: "0.0.1",
      revenueUsd: 0.10, supplyBudget: 0.095, inferenceReserveUsd: 0.005,
      save: async () => {}, logInference: async () => {},
    });
    expect(marketBuy.mock.calls[2][0]).toMatchObject({ serviceId: "42", url: undefined });
    expect(out.books.inputs[2]).toMatchObject({ step: "quote", endpoint: "listing:42" });
    expect(out.citations.map(c => c.source)).not.toContain("listing:42");
    expect(out.citations[0].source).toMatch(/^https:\/\/app\.uniswap\.org\/swap\?chain=base/);
  });

  it("notes a failed quote and still writes the report", async () => {
    const steps: string[] = [];
    const marketBuy = buyWith(steps, [], () => { throw new Error("market /api/call_url: quote agent down"); });
    const out = await runPackageJob("swap 100 USDC to ETH", "pay-q2", {
      marketBuy, listSuppliers: () => withQuote, chatFn, accountId: "0.0.1",
      revenueUsd: 0.10, supplyBudget: 0.095, inferenceReserveUsd: 0.005,
      save: async () => {}, logInference: async () => {},
    });
    expect(steps).toEqual(["search", "fetch", "quote"]);
    expect(out.pipeline.usedQuote).toBe(false);
    const q = out.books.inputs.find(i => i.step === "quote")!;
    expect(q.amountUsd).toBe(0);
    expect(q.note).toMatch(/quote agent down/);
    expect(out.books.inputCostUsd).toBe(0.025);
  });

  it("skips the quote when it no longer fits the job budget", async () => {
    const steps: string[] = [];
    const out = await runPackageJob("price of 1 ETH in USDC", "pay-q3", {
      marketBuy: buyWith(steps, [], () => { throw new Error("should not buy"); }),
      listSuppliers: () => withQuote, chatFn, accountId: "0.0.1",
      revenueUsd: 0.10, supplyBudget: 0.03, inferenceReserveUsd: 0.005,
      save: async () => {}, logInference: async () => {},
    });
    expect(steps).toEqual(["search", "fetch"]);
    expect(out.books.inputs.find(i => i.step === "quote")?.note).toMatch(/remaining/);
  });

  it("never buys a quote for a topic without a swap question", async () => {
    const steps: string[] = [];
    await runPackageJob("How does x402 settle on Hedera?", "pay-q4", {
      marketBuy: buyWith(steps, [], () => { throw new Error("should not buy"); }),
      listSuppliers: () => withQuote, chatFn, accountId: "0.0.1",
      revenueUsd: 0.10, supplyBudget: 0.095, inferenceReserveUsd: 0.005,
      save: async () => {}, logInference: async () => {},
    });
    expect(steps).toEqual(["search", "fetch"]);
  });

  it("falls back to a verified search supplier when tiny search fails", async () => {
    const marketBuy = vi.fn(async (args: any) => {
      if (args.url?.includes("/search")) throw new Error("tiny search down");
      if (args.serviceId === "1") {
        return {
          result: { passages: [{ source: "https://docs.hedera.com", heading: "x402", text: "Settlement uses USDC." }] },
          receipt: { amountUsd: 0.01, transactionId: "0.0.1@9", hashscanUrl: "https://hashscan.io/t/9" },
        };
      }
      return {
        result: { results: [{ url: "https://docs.hedera.com", text: "Settlement uses USDC on Hedera testnet via a facilitator fee payer. The buyer signs a transfer; the facilitator submits it. ".repeat(3) }] },
        receipt: { amountUsd: 0.015, transactionId: "0.0.1@10", hashscanUrl: "https://hashscan.io/t/10" },
      };
    });
    const out = await runPackageJob("Hedera x402", "pay-4", {
      marketBuy, listSuppliers: () => suppliers, chatFn, accountId: "0.0.1",
      findFallbackSearch: async () => ({ serviceId: "1", url: "https://supplier.example/search", priceUsd: 0.01 }),
      revenueUsd: 0.10, supplyBudget: 0.095, inferenceReserveUsd: 0.005,
      save: async () => {}, logInference: async () => {},
    });
    expect(out.books.inputs[0].step).toBe("fallback_search");
    expect(out.books.inputCostUsd).toBe(0.025);
  });
});
