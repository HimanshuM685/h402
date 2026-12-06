// Quote agent: x402-paid Uniswap Trading API routes. Returns quotes, data and unsigned calldata only: this server holds
// no wallet key, never signs and never broadcasts. The x402 middleware settles only answers below 400, so a refused
// input (422) or a failed upstream call (502) is never charged.
import express, { type Request, type Response } from "express";
import type { FacilitatorClient } from "@x402/core/server";
import { DEPTH_PRICE_USD, QUOTE_PRICE_USD, SWAP_PLAN_PRICE_USD } from "../../../packages/shared/src/pins.ts";
import { marketRoutes, type PaidRoute } from "../../../packages/merchant/src/index.ts";
import { apiHeaders, publicCors } from "../../../packages/shared/src/headers.ts";
import {
  CHAINS, QUOTE_INPUT_SCHEMA, SIGNATURE, depth, listTokens, swapPlan, swapStatus, swapTx, uniswapQuote, type UniswapDeps,
} from "../../../packages/shared/src/uniswap.ts";

const usd = (n: number) => `$${n.toFixed(2)}`;
const BASE_USDC = CHAINS.base.tokens.USDC.address;
const chainIds = Object.values(CHAINS).map(c => c.id);
const chainId = { type: "integer", enum: chainIds, default: 8453, description: "Base 8453, Ethereum 1, Unichain 130, Sepolia 11155111, Base Sepolia 84532, Unichain Sepolia 1301" };
const queryChainId = { type: "string", enum: chainIds.map(String), default: "8453", description: chainId.description };
const tokenRef = { type: "string", minLength: 3, maxLength: 42, description: "ETH, WETH, USDC or a 0x token address" };
const tx = { to: "0x...", from: "0x...", data: "0x...", value: "0", chainId: 8453, gasLimit: "..." };

const ROUTES: Record<string, PaidRoute> = {
  "POST /quote": {
    name: "Uniswap Quote",
    price: usd(QUOTE_PRICE_USD),
    description: "Uniswap Trading API swap quote (Base by default; also Ethereum, Unichain, Sepolia testnets): amounts, price impact, gas, route and a Uniswap app link",
    input: { chain: "base", tokenIn: "ETH", tokenOut: "USDC", amount: "1000000000000000000" },
    inputSchema: QUOTE_INPUT_SCHEMA as unknown as Record<string, unknown>,
    outputExample: {
      requestId: "...", routing: "CLASSIC", chain: "base", chainId: 8453, type: "EXACT_INPUT",
      tokenIn: "0x0000000000000000000000000000000000000000", tokenOut: BASE_USDC,
      amountIn: "1000000000000000000", amountOut: "3500000000", priceImpactPct: 0.05,
      gasUseEstimate: "150000", gasFeeUSD: "0.02", routeString: "[V3] 100.00% = ETH -- 0.05% [0x...] --> USDC",
      appUrl: `https://app.uniswap.org/swap?chain=base&inputCurrency=NATIVE&outputCurrency=${BASE_USDC}&value=1&field=input`,
    },
  },
  "POST /depth": {
    name: "Uniswap Depth",
    price: usd(DEPTH_PRICE_USD),
    description: "Uniswap quotes at up to 5 trade sizes: amount out, effective price and price impact per size, and the largest size under 0.5% impact",
    input: { chainId: 8453, tokenIn: "ETH", tokenOut: "USDC", sizes: ["1", "10", "100"] },
    inputSchema: {
      type: "object", additionalProperties: false, required: ["tokenIn", "tokenOut"],
      properties: { chainId, tokenIn: tokenRef, tokenOut: tokenRef,
        sizes: { type: "array", minItems: 1, maxItems: 5, items: { type: "string", pattern: "^[0-9]+(\\.[0-9]+)?$" }, default: ["1", "10", "100"], description: "trade sizes in human units of tokenIn" } },
    },
    outputExample: {
      pair: "ETH/USDC", chainId: 8453, bestSize: "10", quotedAt: "2026-01-01T00:00:00.000Z",
      rows: [{ sizeIn: "1", amountOut: "3500.12", effectivePrice: 3500.12, priceImpactPct: 0.02, gasUsd: "0.02", route: "[V3] 100.00% = ETH -- 0.05% [0x...] --> USDC" }],
    },
  },
  "GET /tokens": {
    name: "Uniswap Tokens",
    price: usd(QUOTE_PRICE_USD),
    description: "Uniswap's token list for one chain (symbol, address, decimals), optionally filtered by symbol, to resolve tokens before quoting",
    input: { chainId: "8453", symbol: "USDC" },
    inputSchema: { type: "object", additionalProperties: false, properties: { chainId: queryChainId, symbol: { type: "string", maxLength: 20 } } },
    outputExample: { chainId: 8453, tokens: [{ symbol: "USDC", address: BASE_USDC, decimals: 6, chainId: 8453 }] },
  },
  "POST /swap-plan": {
    name: "Uniswap Swap Plan",
    price: usd(SWAP_PLAN_PRICE_USD),
    description: "Everything a wallet needs to swap on Uniswap, unsigned: approval txs, then a permit to sign (finish with /swap-tx) or the swap tx. We never sign or broadcast",
    input: { chainId: 8453, tokenIn: "ETH", tokenOut: "USDC", amount: "0.01", swapper: "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045", slippagePct: 0.5 },
    inputSchema: {
      type: "object", additionalProperties: false, required: ["tokenIn", "tokenOut", "amount", "swapper"],
      properties: { chainId, tokenIn: tokenRef, tokenOut: tokenRef,
        amount: { type: "string", pattern: "^[0-9]+(\\.[0-9]+)?$", description: "human units of tokenIn, e.g. 0.5" },
        swapper: { type: "string", pattern: "^0x[0-9a-fA-F]{40}$", description: "the wallet that will sign and send the swap" },
        slippagePct: { type: "number", exclusiveMinimum: 0, maximum: 50, default: 0.5 } },
    },
    outputExample: {
      steps: [{ type: "approve", tx }, { type: "swap", tx }],
      quote: { amountOut: "35.01", minOut: "34.83", priceImpactPct: 0.01, gasUsd: "0.02", route: "[V3] 100.00% = ETH -- 0.05% [0x...] --> USDC" },
      expiresAt: "2026-01-01T00:01:00.000Z",
    },
  },
  "POST /swap-tx": {
    name: "Uniswap Swap Tx",
    price: usd(QUOTE_PRICE_USD),
    description: "Second half of /swap-plan after the wallet signed the permit: send next.body (quoteId + signature) within expiresAt to get the unsigned swap tx. We never sign or broadcast",
    input: { quoteId: "0".repeat(32), signature: `0x${"0".repeat(130)}` },
    inputSchema: {
      type: "object", additionalProperties: false, required: ["quoteId", "signature"],
      properties: { quoteId: { type: "string", pattern: "^[0-9a-f]{32}$", description: "next.body.quoteId from /swap-plan" },
        signature: { type: "string", pattern: SIGNATURE.source } },
    },
    outputExample: { tx },
  },
  "GET /swap-status": {
    name: "Uniswap Swap Status",
    price: usd(QUOTE_PRICE_USD),
    description: "Uniswap's status for a swap tx (PENDING, SUCCESS, FAILED, NOT_FOUND, ...)",
    input: { chainId: "8453", txHash: `0x${"0".repeat(63)}1` },
    inputSchema: {
      type: "object", additionalProperties: false, required: ["txHash"],
      properties: { chainId: queryChainId, txHash: { type: "string", pattern: "^0x[0-9a-fA-F]{64}$" } },
    },
    outputExample: { status: "SUCCESS", txHash: "0x...", chainId: 8453 },
  },
};

export type QuoteAppOptions = { payTo: string; facilitator?: FacilitatorClient; fetchFn?: typeof fetch; apiKey?: string };

export function createApp(opts: QuoteAppOptions) {
  const app = express();
  app.disable("x-powered-by");
  app.use(apiHeaders);
  app.use(publicCors); // before the x402 middleware so preflights never hit the paywall
  app.set("trust proxy", 1); // behind Nginx: x402 resource URLs must say https
  app.use(express.json({ limit: "10kb" }));
  app.use(marketRoutes({ payTo: opts.payTo, facilitator: opts.facilitator, routes: ROUTES }));

  const apiKey = () => opts.apiKey ?? process.env.UNISWAP_API_KEY;

  app.get("/", (_req, res) => {
    res.json({
      name: "h402 Uniswap quote agent",
      pay: "Every route is paid in testnet USDC over x402 (Hedera); unpaid requests get a 402 quote. Data and unsigned calldata only: no keys, no signing, no broadcasting.",
      payTo: opts.payTo,
      routes: Object.entries(ROUTES).map(([key, r]) => {
        const [method, path] = key.split(" ");
        return { method, path, price: r.price, description: r.description };
      }),
    });
  });

  // Every non-2xx answer means the x402 middleware does not settle: the buyer is not charged. An input Uniswap itself
  // rejects (4xx) therefore costs us an upstream call for free, so each client IP gets a few of those per window;
  // past that it is refused before Uniswap is called, keeping the API key's rate limit for paying calls.
  // ponytail: per-process, per-IP counter; move to a shared store if the quote agent ever runs replicas.
  const rejected = new Map<string, { n: number; until: number }>();
  const FREE_REJECTS = 10, WINDOW_MS = 10 * 60_000;
  const overLimit = (ip: string) => { const r = rejected.get(ip); return !!r && r.until > Date.now() && r.n >= FREE_REJECTS; };
  const countReject = (ip: string) => {
    const now = Date.now();
    for (const [k, v] of rejected) if (v.until <= now) rejected.delete(k);
    const r = rejected.get(ip) ?? { n: 0, until: now + WINDOW_MS };
    r.n++;
    rejected.set(ip, r);
  };

  const paid = (label: string, work: (req: Request, deps: UniswapDeps) => Promise<unknown>) => async (req: Request, res: Response) => {
    const key = apiKey();
    if (!key) return void res.status(503).json({ error: "Uniswap data is unavailable right now. You were not charged." });
    const ip = req.ip ?? "?";
    if (overLimit(ip)) return void res.status(429).json({ error: "Too many requests Uniswap rejected. Check your input and retry in a few minutes. You were not charged." });
    try {
      res.json(await work(req, { apiKey: key, fetchFn: opts.fetchFn }));
    } catch (e) {
      const status = (e as { status?: number }).status;
      if ((e as { upstream?: number }).upstream !== undefined) countReject(ip);
      if (status && status < 500) return void res.status(status).json({ error: (e as Error).message });
      console.error(`${label} failed:`, (e as Error).message); // message only: never the request headers
      res.status(502).json({ error: `The ${label} request to Uniswap failed. You were not charged.` });
    }
  };
  app.post("/quote", paid("quote", (req, deps) => uniswapQuote(req.body, deps)));
  app.post("/depth", paid("depth", (req, deps) => depth(req.body, deps)));
  app.get("/tokens", paid("tokens", (req, deps) => listTokens(req.query, deps)));
  app.post("/swap-plan", paid("swap-plan", (req, deps) => swapPlan(req.body, deps)));
  app.post("/swap-tx", paid("swap-tx", (req, deps) => swapTx(req.body, deps)));
  app.get("/swap-status", paid("swap-status", (req, deps) => swapStatus(req.query, deps)));
  return app;
}
