// Uniswap Trading API client: the only code that calls Uniswap. Used by apps/quote-agent.
// Nothing here signs, broadcasts or writes on chain: it returns quotes, data and unsigned calldata. Never log the API key.
export const UNISWAP_QUOTE_URL = "https://trade-api.gateway.uniswap.org/v1/quote";
const NATIVE = "0x0000000000000000000000000000000000000000";
// Placeholder swapper: a quote needs one, and we never build a swap from it. A plain address, not 0x…01 (a precompile).
export const QUOTE_SWAPPER = "0x000000000000000000000000000000000000dEaD";
// AMM pools only (Uniswap's equivalent of the old CLASSIC preference): UniswapX answers have none of the fields we sell.
// So a quote is the best AMM route, which can be worse than the Uniswap app's (it also routes through UniswapX).
const QUOTE_PROTOCOLS = ["V2", "V3", "V4"] as const;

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
  const amount = parseUnits(num, t.decimals);
  if (!amount) return null;
  return { chain: chainName, tokenIn: from.toUpperCase(), tokenOut: to.toUpperCase(), amount, type: "EXACT_INPUT" };
}

/** Human units ("1.5") to atomic units, or null when not a positive number with at most `decimals` decimals. */
export function parseUnits(value: string, decimals: number): string | null {
  if (!/^\d{1,40}(\.\d+)?$/.test(value)) return null;
  const [w, f = ""] = value.split(".");
  if (f.length > decimals) return null;
  const amount = BigInt(w + f.padEnd(decimals, "0")).toString();
  return amount === "0" ? null : amount;
}

export const formatUnits = (atomic: string, decimals: number) => human(atomic, decimals)!;

// ---- Paid routes beyond /quote: /depth, /tokens, /swap-plan, /swap-tx, /swap-status ----

export const UNISWAP_API = "https://trade-api.gateway.uniswap.org/v1";
export type UniswapDeps = { apiKey: string; fetchFn?: typeof fetch };
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

/** One Trading API call, 8 s timeout. Upstream 4xx (but 401/403/429) becomes 422 with Uniswap's message; anything else 502. */
async function call(path: string, deps: UniswapDeps, init: { body?: unknown; query?: Record<string, string> } = {}): Promise<any> {
  const url = new URL(`${UNISWAP_API}/${path}`);
  for (const [k, v] of Object.entries(init.query ?? {})) url.searchParams.set(k, v);
  const res = await (deps.fetchFn ?? fetch)(url.href, {
    method: init.body === undefined ? "GET" : "POST",
    headers: {
      "x-api-key": deps.apiKey,
      "Content-Type": "application/json",
      Accept: "application/json",
      "x-universal-router-version": "2.1.2", // must match across /quote and /swap
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    signal: AbortSignal.timeout(8_000),
  });
  const body: any = await res.json().catch(() => null);
  if (res.status >= 400 && res.status < 500 && res.status !== 401 && res.status !== 403 && res.status !== 429) {
    throw Object.assign(bad(`uniswap: ${String(body?.detail ?? body?.errorCode ?? res.status).slice(0, 200)}`), { upstream: res.status });
  }
  if (!res.ok) throw bad(`uniswap ${path} failed (${res.status})`, 502);
  return body;
}

// In-memory cache to stay under Uniswap's rate limits. Failed loads are not kept. QUOTE_CACHE_TTL_MS overrides every TTL
// (0 turns caching off).
// ponytail: per-process map, swept on each use; add an LRU cap if memory ever matters.
const cache = new Map<string, { expires: number; value: Promise<unknown> }>();
function cached<T>(key: string, ttlMs: number, load: () => Promise<T>): Promise<T> {
  const env = process.env.QUOTE_CACHE_TTL_MS;
  const ttl = env !== undefined && env !== "" ? Number(env) : ttlMs;
  if (!(ttl > 0)) return load();
  const now = Date.now();
  for (const [k, v] of cache) if (v.expires <= now) cache.delete(k);
  const hit = cache.get(key);
  if (hit) return hit.value as Promise<T>;
  const value = load();
  cache.set(key, { expires: now + ttl, value });
  value.catch(() => cache.delete(key));
  return value;
}

/** chainId (number or numeric string) to one of CHAINS. Defaults to Base. */
export function chainById(id: unknown = CHAINS[DEFAULT_CHAIN].id) {
  const n = Number(id);
  const chainName = Object.keys(CHAINS).find(k => CHAINS[k].id === n);
  if (!chainName) throw bad(`chainId must be one of ${Object.values(CHAINS).map(c => c.id).join(", ")}`);
  return { chainName, chain: CHAINS[chainName] };
}

type ListedToken = { symbol: string; address: string; decimals: number; chainId: number };

/** Uniswap's default token list (GET /tokens?sort=default ignores chainId, so we filter). Cached 10 min. */
function tokenList(deps: UniswapDeps): Promise<ListedToken[]> {
  return cached("tokens", 600_000, async () => {
    const body = await call("tokens", deps, { query: { sort: "default" } });
    if (!Array.isArray(body?.tokens)) throw bad("uniswap tokens: unexpected response", 502);
    return body.tokens
      .filter((t: any) => typeof t?.address === "string" && Number.isInteger(Number(t.decimals)))
      .map((t: any) => ({ symbol: String(t.symbol ?? ""), address: t.address, decimals: Number(t.decimals), chainId: Number(t.chainId) }));
  });
}

/** GET /tokens: Uniswap's token list for one chain, optionally one symbol. */
export async function listTokens(q: { chainId?: unknown; symbol?: unknown }, deps: UniswapDeps) {
  const { chain } = chainById(q.chainId);
  const symbol = typeof q.symbol === "string" && q.symbol ? q.symbol.toUpperCase() : undefined;
  const tokens = (await tokenList(deps)).filter(t => t.chainId === chain.id && (!symbol || t.symbol.toUpperCase() === symbol));
  return { chainId: chain.id, tokens };
}

/** Resolve tokenIn/tokenOut (CHAINS symbols, or addresses from Uniswap's token list) with their decimals. */
async function pair(i: { chainId?: unknown; tokenIn?: unknown; tokenOut?: unknown }, deps: UniswapDeps) {
  const { chainName, chain } = chainById(i.chainId);
  const tok = async (ref: unknown) => {
    if (typeof ref !== "string") throw bad("tokenIn and tokenOut required");
    const known = chain.tokens[ref.toUpperCase()];
    if (known) return { symbol: ref.toUpperCase(), ...known };
    if (!ADDRESS.test(ref)) throw bad(`unknown token ${ref}: use ${Object.keys(chain.tokens).join(", ")} or a 0x address`);
    const hit = (await tokenList(deps)).find(t => t.chainId === chain.id && t.address.toLowerCase() === ref.toLowerCase());
    if (!hit) throw bad(`token ${ref} is not in Uniswap's token list for chain ${chain.id}, so its decimals are unknown; see GET /tokens`);
    return { symbol: hit.symbol, address: hit.address, decimals: hit.decimals };
  };
  const tIn = await tok(i.tokenIn), tOut = await tok(i.tokenOut);
  return { chainName, chain, tIn, tOut };
}

/** CLASSIC (V2/V3/V4) quote, raw upstream response. Any other routing is refused with 422. */
async function classicQuote(r: ReturnType<typeof resolveQuote>, deps: UniswapDeps, slippagePct?: number): Promise<any> {
  const resp = await call("quote", deps, { body: {
    type: r.type, amount: r.amount, tokenInChainId: r.chain.id, tokenOutChainId: r.chain.id,
    tokenIn: r.tokenIn.address, tokenOut: r.tokenOut.address, swapper: r.swapper, protocols: QUOTE_PROTOCOLS,
    ...(slippagePct === undefined ? {} : { slippageTolerance: slippagePct }),
  } });
  if (resp?.routing !== "CLASSIC" || !resp.quote) throw bad("non-classic route, not supported");
  return resp;
}

const pct = (v: unknown) => (v === undefined || v === null || !Number.isFinite(Number(v)) ? null : Number(v));

/** POST /depth: one quote per size, to see how large a trade can be before the price moves too much. */
export async function depth(input: unknown, deps: UniswapDeps) {
  const i = (input ?? {}) as { chainId?: unknown; tokenIn?: unknown; tokenOut?: unknown; sizes?: unknown };
  const sizes = i.sizes ?? ["1", "10", "100"];
  if (!Array.isArray(sizes) || !sizes.length || sizes.length > 5 || !sizes.every(s => typeof s === "string")) {
    throw bad("sizes must be 1 to 5 strings in human units, e.g. [\"1\",\"10\"]");
  }
  const { chainName, chain, tIn, tOut } = await pair(i, deps);
  const amounts = sizes.map(s => parseUnits(s, tIn.decimals) ?? (() => { throw bad(`size ${s} must be a positive number with at most ${tIn.decimals} decimals`); })());
  const rows = await Promise.all(sizes.map(async (sizeIn: string, n) => {
    const r = resolveQuote({ chain: chainName, tokenIn: tIn.address, tokenOut: tOut.address, amount: amounts[n] });
    const resp = await cached(`depth:${chain.id}:${r.tokenIn.address}:${r.tokenOut.address}:${amounts[n]}`.toLowerCase(), 15_000, () => classicQuote(r, deps));
    const q = resp.quote;
    const amountOut = formatUnits(String(q.output?.amount ?? "0"), tOut.decimals);
    return {
      sizeIn, amountOut,
      effectivePrice: Number((Number(amountOut) / Number(sizeIn)).toPrecision(12)),
      priceImpactPct: pct(q.priceImpact),
      gasUsd: q.gasFeeUSD == null ? null : String(q.gasFeeUSD),
      route: q.routeString ?? null,
    };
  }));
  const ok = rows.filter(r => r.priceImpactPct !== null && r.priceImpactPct < 0.5).sort((a, b) => Number(b.sizeIn) - Number(a.sizeIn));
  return { pair: `${tIn.symbol}/${tOut.symbol}`, chainId: chain.id, rows, bestSize: ok[0]?.sizeIn ?? null, quotedAt: new Date().toISOString() };
}

/**
 * POST /swap-plan: what the agent's own wallet needs to swap. Approval txs, then either an EIP-712 permit to sign
 * (finish with /swap-tx) or the swap tx. Everything is unsigned; we never sign or broadcast.
 */
export async function swapPlan(input: unknown, deps: UniswapDeps) {
  const i = (input ?? {}) as { chainId?: unknown; tokenIn?: unknown; tokenOut?: unknown; amount?: unknown; swapper?: unknown; slippagePct?: unknown };
  if (typeof i.swapper !== "string" || !ADDRESS.test(i.swapper)) throw bad("swapper (the wallet that will swap) must be a 0x address");
  const slippage = i.slippagePct ?? 0.5;
  if (typeof slippage !== "number" || !(slippage > 0) || slippage > 50) throw bad("slippagePct must be a number above 0 and at most 50");
  const { chainName, chain, tIn, tOut } = await pair(i, deps);
  const amount = typeof i.amount === "string" ? parseUnits(i.amount, tIn.decimals) : null;
  if (!amount) throw bad(`amount must be a positive number string in human units with at most ${tIn.decimals} decimals`);
  const r = resolveQuote({ chain: chainName, tokenIn: tIn.address, tokenOut: tOut.address, amount, swapper: i.swapper });

  const [approval, resp] = await Promise.all([
    r.tokenIn.address === NATIVE ? null : call("check_approval", deps, { body: {
      walletAddress: r.swapper, token: r.tokenIn.address, amount, chainId: chain.id, tokenOut: r.tokenOut.address, tokenOutChainId: chain.id,
    } }),
    classicQuote(r, deps, slippage),
  ]);
  const steps: Record<string, unknown>[] = [];
  if (approval?.cancel) steps.push({ type: "approve", tx: approval.cancel, note: "reset the existing allowance first" });
  if (approval?.approval) steps.push({ type: "approve", tx: approval.approval });

  let expiresAt = new Date(Date.now() + 60_000).toISOString();
  if (resp.permitData) {
    steps.push({
      type: "sign_permit", typedData: resp.permitData,
      next: { method: "POST", path: "/swap-tx", body: { quote: resp.quote, permitData: resp.permitData, signature: "<your EIP-712 signature of typedData>" } },
    });
    const deadline = Number(resp.permitData.values?.sigDeadline);
    if (Number.isFinite(deadline) && deadline > 0) expiresAt = new Date(deadline * 1000).toISOString();
  } else {
    const swap = await call("swap", deps, { body: { quote: resp.quote } });
    if (!swap?.swap) throw bad("uniswap swap: no transaction returned", 502);
    steps.push({ type: "swap", tx: swap.swap });
  }
  const q = resp.quote;
  const min = q.output?.minimumAmount ?? q.aggregatedOutputs?.[0]?.minAmount;
  return {
    steps,
    quote: {
      amountOut: formatUnits(String(q.output?.amount ?? "0"), tOut.decimals),
      minOut: min == null ? null : formatUnits(String(min), tOut.decimals),
      priceImpactPct: pct(q.priceImpact),
      gasUsd: q.gasFeeUSD == null ? null : String(q.gasFeeUSD),
      route: q.routeString ?? null,
    },
    expiresAt,
  };
}

/** POST /swap-tx: the swap tx for a quote whose permit the agent has signed. Unsigned; we never broadcast. */
export async function swapTx(input: unknown, deps: UniswapDeps) {
  const i = (input ?? {}) as { quote?: any; signature?: unknown; permitData?: unknown };
  if (!i.quote || typeof i.quote !== "object") throw bad("quote required: the next.body.quote from /swap-plan's sign_permit step");
  if (!i.permitData || typeof i.permitData !== "object") throw bad("permitData required: the typedData from /swap-plan");
  if (typeof i.signature !== "string" || !/^0x([0-9a-fA-F]{128}|[0-9a-fA-F]{130})$/.test(i.signature)) throw bad("signature must be the 0x hex EIP-712 signature of permitData");
  if (i.quote.chainId !== undefined) chainById(i.quote.chainId);
  const body = await call("swap", deps, { body: { quote: i.quote, signature: i.signature, permitData: i.permitData } });
  if (!body?.swap) throw bad("uniswap swap: no transaction returned", 502);
  return { tx: body.swap };
}

/** GET /swap-status: Uniswap's status for a swap tx the agent broadcast. Unknown hashes answer NOT_FOUND. Cached 5 s. */
export async function swapStatus(q: { chainId?: unknown; txHash?: unknown }, deps: UniswapDeps) {
  const { chain } = chainById(q.chainId);
  const txHash = q.txHash;
  if (typeof txHash !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(txHash)) throw bad("txHash must be a 0x transaction hash");
  return cached(`status:${chain.id}:${txHash.toLowerCase()}`, 5_000, async () => {
    let body: any;
    try {
      body = await call("swaps", deps, { query: { txHashes: txHash, chainId: String(chain.id) } });
    } catch (e) {
      if ((e as { upstream?: number }).upstream !== 404) throw e;
    }
    const swaps: any[] = Array.isArray(body?.swaps) ? body.swaps : [];
    const s = swaps.find(x => String(x?.txHash ?? "").toLowerCase() === txHash.toLowerCase()) ?? swaps[0];
    return { status: String(s?.status ?? "NOT_FOUND"), txHash, chainId: chain.id };
  });
}
