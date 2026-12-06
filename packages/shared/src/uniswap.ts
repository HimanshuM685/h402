// Uniswap Trading API client: the only code that calls Uniswap. Used by apps/quote-agent.
// Nothing here signs, broadcasts or writes on chain: it returns quotes, data and unsigned calldata. Never log the API key.
import { randomBytes } from "node:crypto";

export const UNISWAP_API = "https://trade-api.gateway.uniswap.org/v1";
export const UNISWAP_QUOTE_URL = `${UNISWAP_API}/quote`;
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

/** Own-property lookup: a topic or input word like "constructor" must never find Object.prototype members. */
const own = <T>(o: Record<string, T>, k: string): T | undefined => (Object.hasOwn(o, k) ? o[k] : undefined);

function token(chain: Chain, ref: string): Token | { address: string; decimals?: undefined } {
  const known = own(chain.tokens, ref.toUpperCase());
  if (known) return known;
  if (/^0x[0-9a-fA-F]{40}$/.test(ref)) return { address: ref };
  throw bad(`unknown token ${ref}: use ${Object.keys(chain.tokens).join(", ")} or a 0x address`);
}

/** Validate input and resolve chain + token addresses. Throws status 422 errors. */
export function resolveQuote(input: unknown) {
  const i = (input ?? {}) as Partial<QuoteInput>;
  const chainName = i.chain ?? DEFAULT_CHAIN;
  const chain = typeof chainName === "string" ? own(CHAINS, chainName) : undefined;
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
  // We ask for V2/V3/V4 only, so anything else (or an unreadable body) is an upstream fault: 502, logged, not charged.
  if (resp?.routing !== "CLASSIC" || !resp.quote) throw bad(`uniswap returned ${resp?.routing ?? "no"} routing, not CLASSIC`, 502);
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
export async function uniswapQuote(input: unknown, deps: UniswapDeps): Promise<QuoteResult> {
  const r = resolveQuote(input);
  return mapClassicQuote(await call("quote", deps, { body: quoteBody(r) }), r);
}

/**
 * Spot a swap/price question in a report topic, e.g. "price of 1 ETH in USDC on unichain" or "swap 250 USDC to ETH".
 * Returns a quote input (amount in atomic units) or null. Only symbols from CHAINS count.
 */
export function topicToQuote(topic: string): QuoteInput | null {
  const m = topic.match(/\b(\d+(?:\.\d+)?)\s*(ETH|WETH|USDC)\s+(?:to|for|in|into|->)\s+(ETH|WETH|USDC)\b(?:.*?\bon\s+([a-z-]+))?/i);
  if (!m || !/\b(swap|quote|price|convert|worth|rate|uniswap)\b/i.test(topic)) return null;
  const [, num, from, to, onChain] = m;
  const chainName = onChain && own(CHAINS, onChain.toLowerCase()) ? onChain.toLowerCase() : DEFAULT_CHAIN;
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

/** Atomic units from Uniswap to human units. Anything but plain digits is an upstream fault (502). */
export function formatUnits(atomic: string, decimals: number) {
  if (!/^\d{1,80}$/.test(atomic)) throw bad(`uniswap returned an unreadable amount ${atomic.slice(0, 40)}`, 502);
  return human(atomic, decimals)!;
}

// ---- Paid routes beyond /quote: /depth, /tokens, /swap-plan, /swap-tx, /swap-status ----

export type UniswapDeps = { apiKey: string; fetchFn?: typeof fetch };
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

const quoteBody = (r: ReturnType<typeof resolveQuote>, slippagePct?: number) => ({
  type: r.type, amount: r.amount, tokenInChainId: r.chain.id, tokenOutChainId: r.chain.id,
  tokenIn: r.tokenIn.address, tokenOut: r.tokenOut.address, swapper: r.swapper, protocols: QUOTE_PROTOCOLS,
  ...(slippagePct === undefined ? {} : { slippageTolerance: slippagePct }),
});

/**
 * One Trading API call, 15 s timeout. Upstream 4xx (but 401/403/429) becomes 422 with Uniswap's message and
 * `upstream` set, so the app can limit unpaid upstream rejections; anything else 502.
 */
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
    signal: AbortSignal.timeout(15_000),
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
  value.catch(() => { if (cache.get(key)?.value === value) cache.delete(key); }); // never a newer load's entry
  return value;
}
/** Tests: forget every cached answer. */
export const clearUniswapCache = () => cache.clear();

/** chainId (an integer, or a string of digits from a query) to one of CHAINS. Defaults to Base. */
export function chainById(id: unknown = CHAINS[DEFAULT_CHAIN].id) {
  const n = Number.isInteger(id) ? id as number : typeof id === "string" && /^\d{1,10}$/.test(id) ? Number(id) : NaN;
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
      .filter((t: any) => typeof t?.address === "string" && ADDRESS.test(t.address)
        && Number.isInteger(t.decimals) && t.decimals >= 0 && t.decimals <= 36)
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
    const t = token(chain, ref); // CHAINS symbol, or a 0x address whose decimals come from Uniswap's list
    if (t.decimals !== undefined) return { symbol: ref.toUpperCase(), address: t.address, decimals: t.decimals };
    const hit = (await tokenList(deps)).find(l => l.chainId === chain.id && l.address.toLowerCase() === ref.toLowerCase());
    if (!hit) throw bad(`token ${ref} is not in Uniswap's token list for chain ${chain.id}, so its decimals are unknown; see GET /tokens`);
    return { symbol: hit.symbol, address: hit.address, decimals: hit.decimals };
  };
  const [tIn, tOut] = await Promise.all([tok(i.tokenIn), tok(i.tokenOut)]);
  return { chainName, chain, tIn, tOut };
}

/** CLASSIC (V2/V3/V4) quote, raw upstream response. Anything else is an upstream fault (502), as in mapClassicQuote. */
async function classicQuote(r: ReturnType<typeof resolveQuote>, deps: UniswapDeps, slippagePct?: number): Promise<any> {
  const resp = await call("quote", deps, { body: quoteBody(r, slippagePct) });
  if (resp?.routing !== "CLASSIC" || !resp.quote) throw bad(`uniswap returned ${resp?.routing ?? "no"} routing, not CLASSIC`, 502);
  return resp;
}

// /swap-plan quotes waiting for their permit signature (/swap-tx), by quoteId.
// ponytail: per-process map, swept on each plan; a second quote-agent replica would need a shared store.
const PLAN_TTL_MS = 120_000;
const plans = new Map<string, { quote: unknown; permitData: unknown; expires: number }>();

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
  // A size the pools cannot fill is an answer, not a failure: that row carries Uniswap's error and the rest still sell.
  // Upstream outages (502) still fail the whole call, unsettled.
  const rows = await Promise.all(sizes.map(async (sizeIn: string, n) => {
    const r = resolveQuote({ chain: chainName, tokenIn: tIn.address, tokenOut: tOut.address, amount: amounts[n] });
    let resp: any;
    try {
      resp = await cached(`depth:${chain.id}:${r.tokenIn.address}:${r.tokenOut.address}:${amounts[n]}`.toLowerCase(), 15_000, () => classicQuote(r, deps));
    } catch (e) {
      if ((e as { upstream?: number }).upstream === undefined) throw e;
      return { sizeIn, amountOut: null, effectivePrice: null, priceImpactPct: null, gasUsd: null, route: null, error: (e as Error).message };
    }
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
  // Nothing quoted at all: refuse (422, unsettled) with Uniswap's first reason.
  if (rows.every(r => r.amountOut === null)) throw Object.assign(bad(String((rows[0] as { error?: string }).error)), { upstream: 404 });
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

  // The route and minOut go stale in seconds, so the plan expires long before the permit's own sigDeadline.
  let expires = Date.now() + PLAN_TTL_MS;
  if (resp.permitData) {
    const deadline = Number(resp.permitData.values?.sigDeadline);
    if (Number.isFinite(deadline) && deadline > 0) expires = Math.min(expires, deadline * 1000);
    const quoteId = randomBytes(16).toString("hex");
    for (const [k, v] of plans) if (v.expires <= Date.now()) plans.delete(k);
    plans.set(quoteId, { quote: resp.quote, permitData: resp.permitData, expires });
    steps.push({
      type: "sign_permit", typedData: resp.permitData,
      next: { method: "POST", path: "/swap-tx", body: { quoteId, signature: "<your EIP-712 signature of typedData>" } },
    });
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
    expiresAt: new Date(expires).toISOString(),
  };
}

export const SIGNATURE = /^0x([0-9a-fA-F]{128}|[0-9a-fA-F]{130})$/;

/**
 * POST /swap-tx: the swap tx for a /swap-plan quote whose permit the agent has signed. Unsigned; we never broadcast.
 * The quote never leaves this server: the buyer sends the quoteId, so nobody can push their own body to Uniswap.
 */
export async function swapTx(input: unknown, deps: UniswapDeps) {
  const i = (input ?? {}) as { quoteId?: unknown; signature?: unknown };
  if (typeof i.signature !== "string" || !SIGNATURE.test(i.signature)) throw bad("signature must be the 0x hex EIP-712 signature of the permit's typedData");
  const plan = typeof i.quoteId === "string" ? plans.get(i.quoteId) : undefined;
  if (!plan || plan.expires <= Date.now()) throw bad("quoteId is unknown or expired; call /swap-plan again for a fresh quote");
  const body = await call("swap", deps, { body: { quote: plan.quote, signature: i.signature, permitData: plan.permitData } });
  if (!body?.swap) throw bad("uniswap swap: no transaction returned", 502);
  plans.delete(i.quoteId as string); // one swap tx per plan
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
    // Only a swap with this exact hash counts: never report another transaction's status under the caller's hash.
    const s = swaps.find(x => String(x?.txHash ?? "").toLowerCase() === txHash.toLowerCase());
    return { status: String(s?.status ?? "NOT_FOUND"), txHash, chainId: chain.id };
  });
}
