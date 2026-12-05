// Quote agent: paid POST /quote returns a Uniswap Trading API swap quote (CLASSIC routing). Quotes only, no swaps.
import express from "express";
import { QUOTE_PRICE_USD } from "../../../packages/shared/src/pins.ts";
import { marketRoutes } from "../../../packages/merchant/src/index.ts";
import { apiHeaders, publicCors } from "../../../packages/shared/src/headers.ts";
import { QUOTE_INPUT_SCHEMA, uniswapQuote } from "../../../packages/shared/src/uniswap.ts";

const PAY_TO = process.env.QUOTE_ID!;
const PRICE = `$${QUOTE_PRICE_USD.toFixed(2)}`;

const app = express();
app.disable("x-powered-by");
app.use(apiHeaders);
app.use(publicCors); // before the x402 middleware so preflights never hit the paywall
app.set("trust proxy", 1); // behind Nginx: x402 resource URLs must say https
app.use(express.json({ limit: "10kb" }));
app.use(marketRoutes({
  payTo: PAY_TO,
  routes: {
    "POST /quote": {
      name: "Uniswap Quote",
      price: PRICE,
      description: "Uniswap Trading API swap quote (Base by default; also Ethereum, Unichain, Sepolia testnets): amounts, price impact, gas, route and a Uniswap app link",
      input: { chain: "base", tokenIn: "ETH", tokenOut: "USDC", amount: "1000000000000000000" },
      inputSchema: QUOTE_INPUT_SCHEMA as unknown as Record<string, unknown>,
      outputExample: {
        requestId: "...", routing: "CLASSIC", chain: "base", chainId: 8453, type: "EXACT_INPUT",
        tokenIn: "0x0000000000000000000000000000000000000000", tokenOut: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
        amountIn: "1000000000000000000", amountOut: "3500000000", priceImpactPct: 0.05,
        gasUseEstimate: "150000", gasFeeUSD: "0.02", routeString: "[V3] 100.00% = ETH -- 0.05% [0x...] --> USDC",
        appUrl: "https://app.uniswap.org/swap?chain=base&inputCurrency=NATIVE&outputCurrency=0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913&value=1&field=input",
      },
    },
  },
}));

app.get("/", (_req, res) => {
  res.json({
    name: "h402 Uniswap quote agent",
    pay: `POST /quote costs ${PRICE} in testnet USDC over x402 (Hedera); unpaid requests get a 402 quote`,
    payTo: PAY_TO,
  });
});

app.post("/quote", async (req, res) => {
  // Every non-2xx answer means the x402 middleware does not settle: the buyer is not charged.
  const apiKey = process.env.UNISWAP_API_KEY;
  if (!apiKey) return void res.status(503).json({ error: "Quotes are unavailable right now. You were not charged." });
  try {
    res.json(await uniswapQuote(req.body, { apiKey }));
  } catch (e) {
    const status = (e as { status?: number }).status;
    if (status && status < 500) return void res.status(status).json({ error: (e as Error).message });
    console.error("quote failed:", (e as Error).message); // message only: never the request headers
    res.status(502).json({ error: "The quote could not be completed. You were not charged." });
  }
});

const port = Number(process.env.QUOTE_PORT ?? 4023);
app.listen(port, () => console.log(`quote agent on :${port}, payTo ${PAY_TO}, price ${PRICE}`));
