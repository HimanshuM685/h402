// Pack agent: three composite routes on one wallet (PACK_ID). Pins are live catalog listing ids (6 Dec 2026);
// override with env when a listing moves. Max prices are the live 402 quotes.
import type { PlannedCall } from "../../report-agent/src/budget.ts";

export type Kind = "brief" | "spec" | "audit";
export type Endpoint = { id: string; serviceId?: string; url: string; method: "GET" | "POST"; maxPriceUsd: number };

const opt = (k: string) => process.env[k]?.trim() || undefined;
const num = (k: string, fallback: number) => {
  const raw = opt(k);
  if (raw === undefined) return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`${k}: expected a positive number, got ${raw}`);
  return n;
};
const ep = (id: string, envPrefix: string, serviceId: string, url: string, method: "GET" | "POST", maxPriceUsd: number): Endpoint => ({
  id, serviceId: opt(`${envPrefix}_SERVICE_ID`) ?? serviceId, url: opt(`${envPrefix}_URL`) ?? url, method, maxPriceUsd: num(`${envPrefix}_MAX_USD`, maxPriceUsd),
});

export const PRICES: Record<Kind, number> = {
  brief: num("PACK_PRICE_BRIEF_USD", 0.08),
  spec: num("PACK_PRICE_SPEC_USD", 0.05),
  audit: num("PACK_PRICE_AUDIT_USD", 0.18),
};
export const priceStr = (kind: Kind) => `$${PRICES[kind]}`;
export const INFERENCE_RESERVE_USD = num("PACK_INFERENCE_RESERVE_USD", 0.005);

const TINY = "https://tinyx402.007575.xyz/api/hedera/v1";
export function packEndpoints() {
  return {
    quote: ep("quote", "PACK_QUOTE", "13", "https://quote.h402.007575.xyz/quote", "POST", 0.01),
    search: ep("search", "PACK_SEARCH", "11", `${TINY}/search`, "GET", 0.01),
    fetch: ep("fetch", "PACK_FETCH", "10", `${TINY}/fetch`, "POST", 0.015),
    browser: ep("browser", "PACK_BROWSER", "12", `${TINY}/browser`, "POST", 0.03),
    corpusSearch: ep("search", "PACK_SUPPLIER_SEARCH", "1", "https://supplier.h402.007575.xyz/search", "POST", 0.01),
    extract: ep("extract", "PACK_SUPPLIER_EXTRACT", "2", "https://supplier.h402.007575.xyz/extract", "POST", 0.01),
    kashf: ep("statement", "PACK_KASHF", "9", "https://api.testnet.kashf.dev/v1/statement", "POST", 0.10),
  };
}
export type PackEndpoints = ReturnType<typeof packEndpoints>;

const call = (e: Endpoint, required = true): PlannedCall => ({ id: e.id, maxPriceUsd: e.maxPriceUsd, required });
/** Planned paid calls per route: the usual path and the most expensive one the pipeline may take. */
export function routePlans(e: PackEndpoints = packEndpoints()): Record<Kind, { typical: PlannedCall[]; worst: PlannedCall[] }> {
  return {
    brief: { typical: [call(e.quote), call(e.search), call(e.fetch)], worst: [call(e.quote), call(e.search), call(e.fetch), call(e.browser)] },
    spec: { typical: [call(e.corpusSearch), call(e.extract)], worst: [call(e.corpusSearch), call(e.fetch)] },
    audit: { typical: [call(e.kashf), call(e.search), call(e.fetch)], worst: [call(e.kashf), call(e.search), call(e.fetch)] },
  };
}
