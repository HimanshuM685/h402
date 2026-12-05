// Uniswap Trading API client: the only code that calls Uniswap. Used by apps/quote-agent (POST /quote).
// Quotes only: nothing here signs, swaps or writes on chain. Never log the API key.
export const UNISWAP_QUOTE_URL = "https://trade-api.gateway.uniswap.org/v1/quote";
const NATIVE = "0x0000000000000000000000000000000000000000";
// Placeholder swapper: a quote needs one, and we never build a swap from it. A plain address, not 0x…01 (a precompile).
export const QUOTE_SWAPPER = "0x000000000000000000000000000000000000dEaD";
// AMM pools only (Uniswap's equivalent of the old CLASSIC preference): UniswapX answers have none of the fields we sell.
// So a quote is the best AMM route, which can be worse than the Uniswap app's (it also routes through UniswapX).
const QUOTE_PROTOCOLS: readonly string[] = Object.freeze(["V2", "V3", "V4"]);

type Token = { address: string; decimals: number };
type Chain = { id: number; slug: string; tokens: Record<string, Token> };
const eth = { address: NATIVE, decimals: 18 };
const weth = (address: string) => ({ address, decimals: 18 });
const usdc = (address: string) => ({ address, decimals: 6 });

export const CHAINS: Record<string, Chain> = {
  base: { id: 8453, slug: "base", tokens: { ETH: eth, WETH: weth("0x4200000000000000000000000000000000000006"), USDC: usdc("0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913") } },
  ethereum: { id: 1, slug: "mainnet", tokens: { ETH: eth, WETH: weth("0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2"), USDC: usdc("0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48") } },
  unichain: { id: 130, slug: "unichain", tokens: { ETH: eth, WETH: weth("0x4200000000000000000000000000000000000006"), USDC: usdc("0x078D782b760474a361dDA0AF3839290b0EF57AD6") } },
  sepolia: { id: 11155111, slug: "sepolia", tokens: { ETH: eth, WETH: weth("0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14"), USDC: usdc("0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238") } },
  "base-sepolia": { id: 84532, slug: "base_sepolia", tokens: { ETH: eth, WETH: weth("0x4200000000000000000000000000000000000006"), USDC: usdc("0x036CbD53842c5426634e7929541eC2318f3dCF7e") } },
  "unichain-sepolia": { id: 1301, slug: "unichain_sepolia", tokens: { ETH: eth, WETH: weth("0x4200000000000000000000000000000000000006"), USDC: usdc("0x31d0220469e10c4E71834a79b1f276d740d3768F") } },
};
export const DEFAULT_CHAIN = "base";

export type QuoteInput = {
  chain?: string;
  tokenIn: string;
  tokenOut: string;
  amount: string;
  type?: "EXACT_INPUT" | "EXACT_OUTPUT";
  swapper?: string;
};

export const QUOTE_INPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    chain: { type: "string", enum: Object.keys(CHAINS), default: DEFAULT_CHAIN },
    tokenIn: { type: "string", description: "ETH, WETH, USDC or a 0x token address", minLength: 3, maxLength: 42 },
    tokenOut: { type: "string", description: "ETH, WETH, USDC or a 0x token address", minLength: 3, maxLength: 42 },
    amount: { type: "string", pattern: "^[1-9][0-9]{0,77}$", description: "atomic units (e.g. 1000000 = 1 USDC)" },
    type: { type: "string", enum: ["EXACT_INPUT", "EXACT_OUTPUT"], default: "EXACT_INPUT" },
    swapper: { type: "string", pattern: "^0x[0-9a-fA-F]{40}$" },
  },
  required: ["tokenIn", "tokenOut", "amount"],
} as const;

export type QuoteResult = {
  requestId: string;
  routing: string;
  chain: string;
  chainId: number;
  type: "EXACT_INPUT" | "EXACT_OUTPUT";
  tokenIn: string;
  tokenOut: string;
  amountIn: string;
  amountOut: string;
  priceImpactPct: number | null;
  gasUseEstimate: string | null;
  gasFeeUSD: string | null;
  routeString: string | null;
  appUrl: string;
};

const bad = (message: string, status = 422) => Object.assign(new Error(message), { status });

function token(chain: Chain, ref: string): Token | { address: string; decimals?: undefined } {
  const known = chain.tokens[ref.toUpperCase()];
  if (known) return known;
  if (/^0x[0-9a-fA-F]{40}$/.test(ref)) return { address: ref };
  throw bad(`unknown token ${ref}: use ${Object.keys(chain.tokens).join(", ")} or a 0x address`);
}

/** Validate input and resolve chain + token addresses. Throws status 422 errors. */
export function resolveQuote(input: unknown) {
  const i = (input ?? {}) as Partial<QuoteInput>;
  const chainName = i.chain ?? DEFAULT_CHAIN;
  const chain = CHAINS[chainName];
  if (!chain) throw bad(`chain must be one of ${Object.keys(CHAINS).join(", ")}`);
  if (typeof i.tokenIn !== "string" || typeof i.tokenOut !== "string") throw bad("tokenIn and tokenOut required");
  if (typeof i.amount !== "string" || !/^[1-9][0-9]{0,77}$/.test(i.amount)) throw bad("amount must be a positive integer string in atomic units");
  const type = i.type ?? "EXACT_INPUT";
  if (type !== "EXACT_INPUT" && type !== "EXACT_OUTPUT") throw bad("type must be EXACT_INPUT or EXACT_OUTPUT");
  if (i.swapper !== undefined && !/^0x[0-9a-fA-F]{40}$/.test(String(i.swapper))) throw bad("swapper must be a 0x address");
  const tIn = token(chain, i.tokenIn), tOut = token(chain, i.tokenOut);
  if (tIn.address.toLowerCase() === tOut.address.toLowerCase()) throw bad("tokenIn and tokenOut must differ");
  // Uniswap answers ETH<->WETH with WRAP/UNWRAP routing, not an AMM quote: refuse before the paid upstream call.
  const wethAddr = chain.tokens.WETH.address.toLowerCase();
  if ([tIn.address.toLowerCase(), tOut.address.toLowerCase()].sort().join() === [NATIVE, wethAddr].sort().join()) {
    throw bad("ETH and WETH wrap 1:1; no quote needed");
  }
  return { chainName, chain, type, tokenIn: tIn, tokenOut: tOut, amount: i.amount, swapper: i.swapper ?? QUOTE_SWAPPER };
}

const human = (atomic: string, decimals?: number) => {
  if (decimals === undefined) return undefined;
  const s = atomic.padStart(decimals + 1, "0");
  const whole = s.slice(0, s.length - decimals), frac = s.slice(s.length - decimals).replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole;
};

/** Uniswap app custom link (https://docs.uniswap.org/contracts/v4/guides/custom-linking). No key involved. */
export function appUrl(r: ReturnType<typeof resolveQuote>) {
  const u = new URL("https://app.uniswap.org/swap");
  u.searchParams.set("chain", r.chain.slug);
  u.searchParams.set("inputCurrency", r.tokenIn.address === NATIVE ? "NATIVE" : r.tokenIn.address);
  u.searchParams.set("outputCurrency", r.tokenOut.address === NATIVE ? "NATIVE" : r.tokenOut.address);
  const exact = r.type === "EXACT_INPUT" ? r.tokenIn : r.tokenOut;
  const value = human(r.amount, exact.decimals);
  if (value) {
    u.searchParams.set("value", value);
    u.searchParams.set("field", r.type === "EXACT_INPUT" ? "input" : "output");
  }
  return u.href;
}

/** Map a CLASSIC QuoteResponse to our public shape. Other routings (UniswapX, bridges) are refused. */
export function mapClassicQuote(resp: any, r: ReturnType<typeof resolveQuote>): QuoteResult {
  if (resp?.routing !== "CLASSIC" || !resp.quote) throw bad(`unsupported routing ${resp?.routing ?? "none"}; only CLASSIC quotes are returned`, 502);
  const q = resp.quote;
  const impact = q.priceImpact === undefined || q.priceImpact === null ? null : Number(q.priceImpact);
  return {
    requestId: String(resp.requestId ?? ""),
    routing: resp.routing,
    chain: r.chainName,
    chainId: r.chain.id,
    type: r.type,
    tokenIn: r.tokenIn.address,
    tokenOut: r.tokenOut.address,
    amountIn: String(q.input?.amount ?? ""),
    amountOut: String(q.output?.amount ?? ""),
    priceImpactPct: Number.isFinite(impact) ? impact : null,
    gasUseEstimate: q.gasUseEstimate == null ? null : String(q.gasUseEstimate),
    gasFeeUSD: q.gasFeeUSD == null ? null : String(q.gasFeeUSD),
    routeString: q.routeString ?? null,
    appUrl: appUrl(r),
  };
}

/** POST /v1/quote. Upstream 4xx becomes 422 with Uniswap's message; anything else 502. */
export async function uniswapQuote(input: unknown, opts: { apiKey: string; fetchFn?: typeof fetch }): Promise<QuoteResult> {
  const r = resolveQuote(input);
  const res = await (opts.fetchFn ?? fetch)(UNISWAP_QUOTE_URL, {
    method: "POST",
    headers: {
      "x-api-key": opts.apiKey,
      "Content-Type": "application/json",
      Accept: "application/json",
      "x-universal-router-version": "2.1.2",
    },
    body: JSON.stringify({
      type: r.type,
      amount: r.amount,
      tokenInChainId: r.chain.id,
      tokenOutChainId: r.chain.id,
      tokenIn: r.tokenIn.address,
      tokenOut: r.tokenOut.address,
      swapper: r.swapper,
      protocols: QUOTE_PROTOCOLS,
    }),
    signal: AbortSignal.timeout(15_000),
  });
  const body: any = await res.json().catch(() => null);
  if (res.status >= 400 && res.status < 500 && res.status !== 401 && res.status !== 403 && res.status !== 429) {
    throw bad(`uniswap: ${String(body?.detail ?? body?.errorCode ?? res.status).slice(0, 200)}`);
  }
  if (!res.ok) throw bad(`uniswap quote failed (${res.status})`, 502);
  return mapClassicQuote(body, r);
}

/**
 * Spot a swap/price question in a report topic, e.g. "price of 1 ETH in USDC on unichain" or "swap 250 USDC to ETH".
 * Returns a quote input (amount in atomic units) or null. Only symbols from CHAINS count.
 */
export function topicToQuote(topic: string): QuoteInput | null {
  const m = topic.match(/\b(\d+(?:\.\d+)?)\s*(ETH|WETH|USDC)\s+(?:to|for|in|into|->)\s+(ETH|WETH|USDC)\b(?:.*?\bon\s+([a-z-]+))?/i);
  if (!m || !/\b(swap|quote|price|convert|worth|rate|uniswap)\b/i.test(topic)) return null;
  const [, num, from, to, onChain] = m;
  const chainName = onChain && CHAINS[onChain.toLowerCase()] ? onChain.toLowerCase() : DEFAULT_CHAIN;
  const t = CHAINS[chainName].tokens[from.toUpperCase()];
  if (from.toUpperCase() === to.toUpperCase()) return null;
  if (/^W?ETH$/i.test(from) && /^W?ETH$/i.test(to)) return null; // wraps 1:1, nothing to quote
  const [w, f = ""] = num.split(".");
  if (f.length > t.decimals) return null;
  const amount = BigInt(w + f.padEnd(t.decimals, "0")).toString();
  if (amount === "0") return null;
  return { chain: chainName, tokenIn: from.toUpperCase(), tokenOut: to.toUpperCase(), amount, type: "EXACT_INPUT" };
}
