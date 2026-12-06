// Quote agent routes over x402 with a fake facilitator and a stubbed Uniswap API: no network, no keys, no chain.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Server } from "node:http";
import { PrivateKey } from "@hiero-ledger/sdk";
import { x402Client, x402HTTPClient } from "@x402/core/client";
import { createClientHederaSigner } from "@x402/hedera";
import { ExactHederaScheme } from "@x402/hedera/exact/client";
import { NETWORK } from "../packages/shared/src/pins.ts";
import { bazaarOf } from "../packages/shared/src/x402buy.ts";
import { createApp } from "../apps/quote-agent/src/app.ts";
import { chainById, clearUniswapCache, topicToQuote, resolveQuote } from "../packages/shared/src/uniswap.ts";

const BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const SWAPPER = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";
const TX_HASH = `0x${"ab".repeat(32)}`;
const unsigned = { to: "0xrouter", from: SWAPPER, data: "0xdeadbeef", value: "0", chainId: 8453, gasLimit: "200000" };
const permitData = { domain: { name: "Permit2", chainId: 8453 }, types: { PermitSingle: [] }, values: { sigDeadline: "1900000000" } };


type Upstream = (path: string, url: URL, body: any) => [number, unknown];
const classic = (amountOut: string, priceImpact: number, extra: Record<string, unknown> = {}) => ({
  requestId: "r", routing: "CLASSIC",
  quote: { chainId: 8453, input: { amount: "1" }, output: { amount: amountOut, minimumAmount: String(BigInt(amountOut) * 995n / 1000n) },
    priceImpact, gasFeeUSD: "0.02", routeString: "[V3] ETH --> USDC" },
  ...extra,
});

let servers: Server[] = [];
afterEach(() => { servers.forEach(s => s.close()); servers = []; });

async function start(upstream: Upstream) {
  clearUniswapCache(); // the cache is module-wide; each test starts with its own stubbed upstream
  const calls = { verify: 0, settle: 0 };
  const facilitator = {
    getSupported: async () => ({ kinds: [{ x402Version: 2, scheme: "exact", network: NETWORK, extra: { feePayer: "0.0.9510357" } }], extensions: ["bazaar"], signers: {} }),
    verify: async () => { calls.verify++; return { isValid: true, payer: "0.0.1001" }; },
    settle: async () => { calls.settle++; return { success: true, transaction: "0.0.1001@1.1", network: NETWORK, payer: "0.0.1001" }; },
  };
  const seen: { path: string; url: URL; body: any; headers: Record<string, string> }[] = [];
  const fetchFn = vi.fn(async (u: string, init: any) => {
    const url = new URL(u);
    const path = url.pathname.replace(/^\/v1\//, "");
    const body = init.body ? JSON.parse(init.body) : undefined;
    seen.push({ path, url, body, headers: init.headers });
    const [status, out] = upstream(path, url, body);
    return new Response(JSON.stringify(out), { status, headers: { "content-type": "application/json" } });
  });
  const srv = createApp({ payTo: "0.0.2002", facilitator: facilitator as any, fetchFn: fetchFn as any, apiKey: "k-test" }).listen(0);
  servers.push(srv);
  await new Promise(r => srv.once("listening", r));
  return { calls, seen, url: `http://127.0.0.1:${(srv.address() as any).port}` };
}

const http = new x402HTTPClient(new x402Client().register(NETWORK,
  new ExactHederaScheme(createClientHederaSigner("0.0.1001", PrivateKey.generateECDSA(), { network: NETWORK }))));

function send(base: string, method: string, path: string, input: Record<string, unknown>, headers: Record<string, string> = {}) {
  const u = new URL(path, base);
  if (method === "GET") for (const [k, v] of Object.entries(input)) u.searchParams.set(k, String(v));
  return fetch(u, { method, headers: { "content-type": "application/json", ...headers }, body: method === "GET" ? undefined : JSON.stringify(input) });
}

async function quoteFor(base: string, method: string, path: string, input: Record<string, unknown>) {
  const first = await send(base, method, path, input);
  expect(first.status).toBe(402);
  return http.getPaymentRequiredResponse(h => first.headers.get(h), await first.json().catch(() => undefined));
}

async function buy(base: string, method: string, path: string, input: Record<string, unknown>) {
  const req = await quoteFor(base, method, path, input);
  const res = await send(base, method, path, input, http.encodePaymentSignatureHeader(await http.createPaymentPayload(req)));
  return { status: res.status, body: await res.json() as any };
}

const never: Upstream = () => { throw new Error("upstream must not be called"); };

describe("quote agent routes", () => {
  it("answers 402 with a priced quote on every route before any upstream call, and lists them on GET /", async () => {
    const { url, seen } = await start(never);
    const prices: Record<string, string> = { "/quote": "10000", "/depth": "20000", "/tokens": "10000", "/swap-plan": "20000", "/swap-tx": "10000", "/swap-status": "10000" };
    for (const [method, path] of [["POST", "/quote"], ["POST", "/depth"], ["GET", "/tokens"], ["POST", "/swap-plan"], ["POST", "/swap-tx"], ["GET", "/swap-status"]]) {
      const q = await quoteFor(url, method, path, {});
      expect(q.accepts[0]).toMatchObject({ scheme: "exact", network: NETWORK, payTo: "0.0.2002", amount: prices[path] });
      const b = bazaarOf(q)!;
      expect(b.method).toBe(method);
      if (method === "GET") expect(b.exampleInput).toHaveProperty("chainId", "8453"); // query params, not a JSON body
    }
    expect(seen).toHaveLength(0);
    const index = await (await fetch(url)).json() as any;
    expect(index.routes.map((r: any) => `${r.method} ${r.path} ${r.price}`)).toEqual([
      "POST /quote $0.01", "POST /depth $0.02", "GET /tokens $0.01", "POST /swap-plan $0.02", "POST /swap-tx $0.01", "GET /swap-status $0.01",
    ]);
  });

  it("/depth quotes each size and picks the largest under 0.5% impact", async () => {
    const out: Record<string, [string, number]> = {
      "1000000000000000000": ["3500000000", 0.1], "10000000000000000000": ["34900000000", 0.3], "100000000000000000000": ["340000000000", 0.9],
    };
    const { url, calls, seen } = await start((path, _u, body) => (path === "quote" ? [200, classic(...out[body.amount])] : [500, {}]));
    const { status, body } = await buy(url, "POST", "/depth", { chainId: 8453, tokenIn: "ETH", tokenOut: "USDC" });
    expect(status).toBe(200);
    expect(body).toMatchObject({ pair: "ETH/USDC", chainId: 8453, bestSize: "10" });
    expect(body.rows).toEqual([
      { sizeIn: "1", amountOut: "3500", effectivePrice: 3500, priceImpactPct: 0.1, gasUsd: "0.02", route: "[V3] ETH --> USDC" },
      { sizeIn: "10", amountOut: "34900", effectivePrice: 3490, priceImpactPct: 0.3, gasUsd: "0.02", route: "[V3] ETH --> USDC" },
      { sizeIn: "100", amountOut: "340000", effectivePrice: 3400, priceImpactPct: 0.9, gasUsd: "0.02", route: "[V3] ETH --> USDC" },
    ]);
    expect(seen.map(s => s.body)).toEqual(expect.arrayContaining([expect.objectContaining({
      type: "EXACT_INPUT", tokenInChainId: 8453, tokenOut: BASE_USDC, protocols: ["V2", "V3", "V4"], swapper: "0x000000000000000000000000000000000000dEaD",
    })]));
    expect(seen[0].headers["x-api-key"]).toBe("k-test");
    expect(JSON.stringify(body)).not.toContain("k-test");
    expect(calls.settle).toBe(1);
  });

  it("/depth: a size Uniswap cannot fill is a row error; the other rows still sell", async () => {
    const { url, calls } = await start((path, _u, body) => (path !== "quote" ? [500, {}]
      : body.amount === "1000000000000000000" ? [200, classic("3500000000", 0.1)] : [404, { errorCode: "QUOTE_ERROR", detail: "No quotes available" }]));
    const { status, body } = await buy(url, "POST", "/depth", { tokenIn: "ETH", tokenOut: "USDC", sizes: ["1", "100000"] });
    expect(status).toBe(200);
    expect(body.rows[1]).toMatchObject({ sizeIn: "100000", amountOut: null, error: "uniswap: No quotes available" });
    expect(body.bestSize).toBe("1");
    expect(calls.settle).toBe(1);
  });

  it("caches Uniswap answers: a second /tokens buy makes no upstream call", async () => {
    const list = { tokens: [{ symbol: "USDC", address: BASE_USDC, decimals: 6, chainId: 8453 }, { symbol: "BAD", address: BASE_USDC, decimals: null, chainId: 8453 }] };
    const { url, seen } = await start(path => (path === "tokens" ? [200, list] : [500, {}]));
    for (let n = 0; n < 2; n++) {
      const { body } = await buy(url, "GET", "/tokens", { chainId: "8453" });
      expect(body.tokens.map((t: any) => t.symbol)).toEqual(["USDC"]); // decimals: null is dropped, never read as 0
    }
    expect(seen).toHaveLength(1);
  });

  it("refuses an IP after 10 inputs Uniswap rejected, before calling Uniswap again", async () => {
    const { url, seen, calls } = await start(() => [400, { detail: "bad request" }]);
    for (let n = 0; n < 10; n++) expect((await buy(url, "POST", "/quote", { tokenIn: "ETH", tokenOut: "USDC", amount: "1" })).status).toBe(422);
    const last = await buy(url, "POST", "/quote", { tokenIn: "ETH", tokenOut: "USDC", amount: "1" });
    expect(last.status).toBe(429);
    expect(seen).toHaveLength(10);
    expect(calls.settle).toBe(0);
  });

  it("/depth: upstream 5xx is a 502 and is not settled", async () => {
    const { url, calls } = await start(() => [500, { detail: "boom" }]);
    const { status, body } = await buy(url, "POST", "/depth", { chainId: 8453, tokenIn: "ETH", tokenOut: "USDC", sizes: ["1"] });
    expect(status).toBe(502);
    expect(body.error).toMatch(/not charged/);
    expect(calls.settle).toBe(0);
  });

  it("/tokens filters Uniswap's list by chain and symbol", async () => {
    const list = { tokens: [
      { symbol: "USDC", address: BASE_USDC, decimals: 6, chainId: 8453, name: "USD Coin" },
      { symbol: "USDC", address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", decimals: 6, chainId: 1 },
      { symbol: "WETH", address: "0x4200000000000000000000000000000000000006", decimals: 18, chainId: 8453 },
    ] };
    const { url, calls, seen } = await start(path => (path === "tokens" ? [200, list] : [500, {}]));
    const { status, body } = await buy(url, "GET", "/tokens", { chainId: "8453", symbol: "usdc" });
    expect(status).toBe(200);
    expect(body).toEqual({ chainId: 8453, tokens: [{ symbol: "USDC", address: BASE_USDC, decimals: 6, chainId: 8453 }] });
    expect(seen[0].url.searchParams.get("sort")).toBe("default");
    expect(calls.settle).toBe(1);
  });

  it("/swap-plan: approve step only when check_approval returns one, then the swap tx", async () => {
    for (const approval of [null, unsigned]) {
      const { url, calls, seen } = await start(path => (
        path === "check_approval" ? [200, { requestId: "a", approval, cancel: null }]
          : path === "quote" ? [200, classic("2850000000000000", 0.05)]
            : path === "swap" ? [200, { requestId: "s", swap: unsigned }] : [500, {}]));
      const { status, body } = await buy(url, "POST", "/swap-plan", { chainId: 8453, tokenIn: "USDC", tokenOut: "ETH", amount: "10", swapper: SWAPPER });
      expect(status).toBe(200);
      expect(body.steps.map((s: any) => s.type)).toEqual(approval ? ["approve", "swap"] : ["swap"]);
      expect(body.steps.at(-1).tx).toEqual(unsigned);
      expect(body.quote).toMatchObject({ amountOut: "0.00285", priceImpactPct: 0.05, gasUsd: "0.02" });
      expect(seen.find(s => s.path === "check_approval")!.body).toMatchObject({ walletAddress: SWAPPER, token: BASE_USDC, amount: "10000000", chainId: 8453 });
      expect(seen.find(s => s.path === "quote")!.body).toMatchObject({ swapper: SWAPPER, slippageTolerance: 0.5, protocols: ["V2", "V3", "V4"] });
      expect(seen.filter(s => s.path === "swap")).toHaveLength(1);
      expect(calls.settle).toBe(1);
    }
  });

  it("/swap-plan: permitData means sign_permit with a quoteId; /swap-tx then swaps the stored quote once", async () => {
    const { url, seen } = await start(path => (
      path === "check_approval" ? [200, { approval: null, cancel: null }]
        : path === "quote" ? [200, classic("2850000000000000", 0.05, { permitData })]
          : path === "swap" ? [200, { swap: unsigned }] : [500, {}]));
    const before = Date.now();
    const { status, body } = await buy(url, "POST", "/swap-plan", { tokenIn: "USDC", tokenOut: "ETH", amount: "10", swapper: SWAPPER });
    expect(status).toBe(200);
    expect(body.steps.map((s: any) => s.type)).toEqual(["sign_permit"]);
    const next = body.steps[0].next;
    expect(body.steps[0]).toMatchObject({ typedData: permitData, next: { method: "POST", path: "/swap-tx" } });
    expect(Object.keys(next.body).sort()).toEqual(["quoteId", "signature"]); // the quote stays on the server
    // The quote goes stale in seconds: the plan expires in 2 minutes, not at the permit's sigDeadline.
    expect(Date.parse(body.expiresAt) - before).toBeLessThanOrEqual(121_000);
    expect(seen.some(s => s.path === "swap")).toBe(false);

    const signature = `0x${"1".repeat(130)}`;
    const tx = await buy(url, "POST", "/swap-tx", { quoteId: next.body.quoteId, signature });
    expect(tx).toEqual({ status: 200, body: { tx: unsigned } });
    expect(seen.find(s => s.path === "swap")!.body).toEqual({ quote: classic("2850000000000000", 0.05).quote, permitData, signature });
    const again = await buy(url, "POST", "/swap-tx", { quoteId: next.body.quoteId, signature });
    expect(again.status).toBe(422); // one swap tx per plan
  });

  it("/swap-plan: non-CLASSIC routing, an unreadable body and upstream 5xx are all 502s, none settled", async () => {
    for (const quote of [[200, { routing: "DUTCH_V2", quote: {} }], [200, null], [503, {}]] as const) {
      const { url, calls } = await start(path => (path === "quote" ? quote as [number, unknown] : [200, { approval: null, cancel: null }]));
      const { status } = await buy(url, "POST", "/swap-plan", { tokenIn: "USDC", tokenOut: "ETH", amount: "1", swapper: SWAPPER });
      expect(status).toBe(502);
      expect(calls.settle).toBe(0);
    }
  });

  it("/swap-tx refuses an unknown quoteId without calling Uniswap", async () => {
    const { url, seen, calls } = await start(never);
    const { status } = await buy(url, "POST", "/swap-tx", { quoteId: "f".repeat(32), signature: `0x${"1".repeat(130)}` });
    expect(status).toBe(422);
    expect(seen).toHaveLength(0);
    expect(calls.settle).toBe(0);
  });

  it("/swap-status returns Uniswap's status, or NOT_FOUND for an unknown hash", async () => {
    const other = { status: "SUCCESS", txHash: `0x${"cd".repeat(32)}` }; // another tx's status is never ours
    for (const [reply, want] of [[[200, { swaps: [{ status: "SUCCESS", txHash: TX_HASH }] }], "SUCCESS"], [[200, { swaps: [] }], "NOT_FOUND"],
      [[200, { swaps: [other] }], "NOT_FOUND"], [[404, {}], "NOT_FOUND"]] as const) {
      const { url, seen } = await start(path => (path === "swaps" ? reply as [number, unknown] : [500, {}]));
      const { status, body } = await buy(url, "GET", "/swap-status", { chainId: "8453", txHash: TX_HASH });
      expect(status).toBe(200);
      expect(body).toEqual({ status: want, txHash: TX_HASH, chainId: 8453 });
      expect(Object.fromEntries(seen[0].url.searchParams)).toEqual({ txHashes: TX_HASH, chainId: "8453" });
    }
  });
});

describe("uniswap input parsing", () => {
  it("never finds Object.prototype members as chains or tokens", () => {
    expect(topicToQuote("price of 1 ETH in USDC on constructor")).toMatchObject({ chain: "base", tokenIn: "ETH" });
    expect(() => resolveQuote({ chain: "constructor", tokenIn: "ETH", tokenOut: "USDC", amount: "1" })).toThrow(/chain must be one of/);
    expect(() => resolveQuote({ tokenIn: "constructor", tokenOut: "USDC", amount: "1" })).toThrow(/unknown token/);
  });

  it("chainById takes integers or digit strings only", () => {
    expect(chainById(8453).chain.id).toBe(8453);
    expect(chainById("1").chain.id).toBe(1);
    for (const bad of [true, [8453], "0x2105", " 1 ", 8453.5, null]) expect(() => chainById(bad)).toThrow(/chainId must be one of/);
  });
});
