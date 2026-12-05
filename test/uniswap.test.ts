import { describe, expect, it, vi } from "vitest";
import { QUOTE_SWAPPER, UNISWAP_QUOTE_URL, resolveQuote, topicToQuote, uniswapQuote } from "../packages/shared/src/uniswap.ts";

const BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const classic = {
  requestId: "req-1",
  routing: "CLASSIC",
  quote: {
    input: { amount: "1000000000000000000", token: "0x0000000000000000000000000000000000000000" },
    output: { amount: "3512345678", token: BASE_USDC },
    priceImpact: 0.04,
    gasUseEstimate: "152000",
    gasFeeUSD: "0.0213",
    routeString: "[V3] 100.00% = ETH -- 0.05% [0xabc] --> USDC",
  },
};
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("uniswap quote client", () => {
  it("posts the required body and headers, then maps a CLASSIC quote", async () => {
    const fetchFn = vi.fn(async (_url: any, _init?: any) => reply(200, classic));
    const out = await uniswapQuote({ tokenIn: "eth", tokenOut: "USDC", amount: "1000000000000000000" }, { apiKey: "k-test", fetchFn: fetchFn as any });

    const [url, init] = fetchFn.mock.calls[0];
    expect(url).toBe(UNISWAP_QUOTE_URL);
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({
      "x-api-key": "k-test", "Content-Type": "application/json", Accept: "application/json", "x-universal-router-version": "2.1.2",
    });
    expect(JSON.parse(init.body)).toEqual({
      type: "EXACT_INPUT", amount: "1000000000000000000", tokenInChainId: 8453, tokenOutChainId: 8453,
      tokenIn: "0x0000000000000000000000000000000000000000", tokenOut: BASE_USDC, swapper: QUOTE_SWAPPER,
      protocols: ["V2", "V3", "V4"],
    });
    expect(out).toMatchObject({
      requestId: "req-1", routing: "CLASSIC", chain: "base", chainId: 8453,
      amountIn: "1000000000000000000", amountOut: "3512345678", priceImpactPct: 0.04,
      gasUseEstimate: "152000", gasFeeUSD: "0.0213", routeString: classic.quote.routeString,
    });
    expect(out.appUrl).toBe(`https://app.uniswap.org/swap?chain=base&inputCurrency=NATIVE&outputCurrency=${BASE_USDC}&value=1&field=input`);
  });

  it("refuses bad input before calling Uniswap", async () => {
    const fetchFn = vi.fn();
    await expect(uniswapQuote({ tokenIn: "ETH", tokenOut: "USDC", amount: "1.5" }, { apiKey: "k", fetchFn: fetchFn as any })).rejects.toMatchObject({ status: 422 });
    await expect(uniswapQuote({ chain: "solana", tokenIn: "ETH", tokenOut: "USDC", amount: "1" }, { apiKey: "k", fetchFn: fetchFn as any })).rejects.toThrow(/chain/);
    await expect(uniswapQuote({ tokenIn: "DOGE", tokenOut: "USDC", amount: "1" }, { apiKey: "k", fetchFn: fetchFn as any })).rejects.toThrow(/unknown token/);
    await expect(uniswapQuote({ tokenIn: "USDC", tokenOut: "usdc", amount: "1" }, { apiKey: "k", fetchFn: fetchFn as any })).rejects.toThrow(/differ/);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("passes Uniswap input errors as 422 and hides auth/server errors as 502", async () => {
    const no = (status: number, body: unknown) => vi.fn(async () => reply(status, body)) as any;
    await expect(uniswapQuote({ tokenIn: "ETH", tokenOut: "USDC", amount: "1" }, { apiKey: "k", fetchFn: no(404, { errorCode: "QUOTE_ERROR", detail: "No quotes available" }) }))
      .rejects.toMatchObject({ status: 422, message: "uniswap: No quotes available" });
    await expect(uniswapQuote({ tokenIn: "ETH", tokenOut: "USDC", amount: "1" }, { apiKey: "k", fetchFn: no(403, { detail: "bad key k" }) }))
      .rejects.toMatchObject({ status: 502 });
    await expect(uniswapQuote({ tokenIn: "ETH", tokenOut: "USDC", amount: "1" }, { apiKey: "k", fetchFn: no(200, { ...classic, routing: "DUTCH_V2" }) }))
      .rejects.toThrow(/CLASSIC/);
  });

  it("refuses ETH<->WETH before calling Uniswap (it answers WRAP/UNWRAP, not a quote)", async () => {
    let called = false;
    const spy = (async () => { called = true; return new Response("{}"); }) as typeof fetch;
    await expect(uniswapQuote({ tokenIn: "ETH", tokenOut: "WETH", amount: "1" }, { apiKey: "k", fetchFn: spy })).rejects.toMatchObject({ status: 422 });
    expect(() => resolveQuote({ tokenIn: "0x4200000000000000000000000000000000000006", tokenOut: "eth", amount: "1" })).toThrow(/wrap/);
    expect(called).toBe(false);
  });

  it("resolves testnets and raw addresses", () => {
    const r = resolveQuote({ chain: "sepolia", tokenIn: "USDC", tokenOut: "0x1111111111111111111111111111111111111111", amount: "5", type: "EXACT_OUTPUT" });
    expect(r.chain.id).toBe(11155111);
    expect(r.type).toBe("EXACT_OUTPUT");
    expect(r.tokenOut.address).toBe("0x1111111111111111111111111111111111111111");
  });
});

describe("topicToQuote", () => {
  it("turns a swap/price topic into an atomic quote input", () => {
    expect(topicToQuote("What is the price of 1 ETH in USDC?")).toEqual({ chain: "base", tokenIn: "ETH", tokenOut: "USDC", amount: "1000000000000000000", type: "EXACT_INPUT" });
    expect(topicToQuote("Swap 250.5 USDC to WETH on unichain")).toEqual({ chain: "unichain", tokenIn: "USDC", tokenOut: "WETH", amount: "250500000", type: "EXACT_INPUT" });
  });

  it("ignores topics without a swap question", () => {
    expect(topicToQuote("How does x402 settle on Hedera?")).toBeNull();
    expect(topicToQuote("We moved 1 ETH to USDC last year")).toBeNull();
    expect(topicToQuote("price of 1 USDC in USDC")).toBeNull();
    expect(topicToQuote("price of 1 ETH in WETH")).toBeNull();
    expect(topicToQuote("price of 1.1234567 USDC in ETH")).toBeNull();
  });
});
