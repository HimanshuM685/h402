// Package-agent supplier config. Defaults point at the live tinyx402 Hedera testnet routes discovered
// via facilitator discovery / live 402 probes (not invented). Override with env when the owner moves them.
export type SupplierEndpoint = {
  id: "search" | "fetch" | "browser" | "quote";
  url: string;
  method: "GET" | "POST";
  maxPriceUsd: number;
  /** When set, market call_service uses this listing id and skips URL import. */
  serviceId?: string;
  required: boolean;
};

const DEFAULTS: Record<SupplierEndpoint["id"], Omit<SupplierEndpoint, "serviceId">> = {
  search: {
    id: "search",
    url: "https://tinyx402.007575.xyz/api/hedera/v1/search",
    method: "GET",
    maxPriceUsd: 0.01,
    required: true,
  },
  fetch: {
    id: "fetch",
    url: "https://tinyx402.007575.xyz/api/hedera/v1/fetch",
    method: "POST",
    maxPriceUsd: 0.015,
    required: true,
  },
  browser: {
    id: "browser",
    url: "https://tinyx402.007575.xyz/api/hedera/v1/browser",
    method: "POST",
    maxPriceUsd: 0.03,
    required: false,
  },
  quote: {
    id: "quote",
    url: "", // https://quote.DOMAIN/quote, filled in packageSuppliers()
    method: "POST",
    maxPriceUsd: 0.01,
    required: false,
  },
};

const num = (raw: string | undefined, fallback: number) => {
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`expected a positive number, got ${raw}`);
  return n;
};

const opt = (k: string) => {
  const v = process.env[k]?.trim();
  return v || undefined;
};

/**
 * Revenue charged for POST /report (must match the paid route price string).
 * Default $0.10 leaves margin over worst-case search+fetch+browser+quote ($0.065) plus inference reserve.
 * Live listing: re-verify / re-register the report merchant after changing REPORT_PRICE_USD (see PR).
 */
export const REPORT_PRICE_USD = num(process.env.REPORT_PRICE_USD, 0.10);

/** x402 price string for marketRoutes (always dollars with up to 6 decimals). */
export const REPORT_PRICE_STR = `$${REPORT_PRICE_USD}`;

/** Held out of the job budget so inference cannot push input spend over revenue. */
export const INFERENCE_RESERVE_USD = num(process.env.REPORT_INFERENCE_RESERVE_USD, 0.005);

/**
 * Absolute cap on paid inputs for one job. Defaults to revenue − inference reserve.
 * Legacy REPORT_SUPPLY_MAX_USD still works as an extra ceiling when set.
 */
export function supplyBudgetUsd(): number {
  const fromRevenue = +(REPORT_PRICE_USD - INFERENCE_RESERVE_USD).toFixed(6);
  const legacy = process.env.REPORT_SUPPLY_MAX_USD;
  if (legacy === undefined || legacy === "") return fromRevenue;
  return Math.min(fromRevenue, num(legacy, fromRevenue));
}

export function packageSuppliers(): SupplierEndpoint[] {
  const ids = (["search", "fetch", "browser", "quote"] as const).filter(id => {
    if (id === "browser") return process.env.PACKAGE_BROWSER_ENABLED !== "0";
    if (id === "quote") return process.env.PACKAGE_QUOTE_ENABLED !== "0" && !!(quoteUrl() || opt("PACKAGE_QUOTE_SERVICE_ID"));
    return true;
  });
  return ids.map(id => {
    const d = DEFAULTS[id];
    const prefix = `PACKAGE_${id.toUpperCase()}`;
    return {
      id,
      url: id === "quote" ? quoteUrl() ?? "" : opt(`${prefix}_URL`) ?? d.url, // empty only when pinned by serviceId
      method: ((opt(`${prefix}_METHOD`) ?? d.method).toUpperCase() as "GET" | "POST"),
      maxPriceUsd: num(opt(`${prefix}_MAX_USD`), d.maxPriceUsd),
      serviceId: opt(`${prefix}_SERVICE_ID`),
      required: d.required,
    };
  });
}

/** Our Uniswap quote agent (optional input): PACKAGE_QUOTE_URL, else https://quote.DOMAIN/quote. */
function quoteUrl() {
  return opt("PACKAGE_QUOTE_URL") ?? (opt("DOMAIN") ? `https://quote.${opt("DOMAIN")}/quote` : undefined);
}

/** Origins the market may import from a live 402 quote for call_url (comma-separated). */
export function externalBuyOrigins(): string[] {
  const raw = process.env.EXTERNAL_BUY_ORIGINS || "https://tinyx402.007575.xyz,https://api.testnet.kashf.dev";
  return raw.split(",").map(s => s.trim().replace(/\/+$/, "")).filter(Boolean);
}
