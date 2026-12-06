// Multi-step paid package pipeline: search → fetch → (browser only if needed) → (Uniswap quote if the topic asks) → LLM report.
import { randomUUID } from "node:crypto";
import { chat } from "../../../packages/shared/src/llm.ts";
<<<<<<< Updated upstream
import type { MarketBuy } from "../../../packages/shared/src/market-buy.ts";
import { topicToQuote } from "../../../packages/shared/src/uniswap.ts";
=======
import { appUrl, resolveQuote, topicToQuote } from "../../../packages/shared/src/uniswap.ts";
>>>>>>> Stashed changes
import { sql } from "../../../packages/shared/src/db.ts";
import { planCalls, remainingAfter } from "./budget.ts";
import {
  INFERENCE_RESERVE_USD, REPORT_PRICE_USD, packageSuppliers, supplyBudgetUsd, type SupplierEndpoint,
} from "./config.ts";
import { costFromReceipt, saveJobBooks, summarizeBooks, type InputCost, type JobBooks } from "./books.ts";

export type PipelineDeps = {
  marketBuy: MarketBuy;
  listSuppliers?: () => SupplierEndpoint[];
  findFallbackSearch?: () => Promise<{ serviceId: string; url: string; priceUsd: number } | null>;
  chatFn?: typeof chat;
  accountId: string;
  revenueUsd?: number;
  supplyBudget?: number;
  inferenceReserveUsd?: number;
  save?: typeof saveJobBooks;
  logInference?: (jobId: string, r: Awaited<ReturnType<typeof chat>>) => Promise<void>;
};

export type Passage = { source: string; heading?: string; text: string };

// Books name what was bought: a pinned listing by its id (the configured URL may point elsewhere), else the URL.
export const endpointOf = (ep: { url: string; serviceId?: string }) => ep.serviceId ? `listing:${ep.serviceId}` : ep.url;

export const looksLikeJsShell = (text: string) => {
  const t = text.trim();
  if (t.length < 120) return true;
  // Common SPA empty-root markers with almost no prose.
  if (/<div id=["'](root|__next|app)["']>\s*<\/div>/i.test(t) && t.replace(/<[^>]+>/g, " ").trim().length < 200) return true;
  return false;
};

export function passagesFromSearch(result: any): Passage[] {
  const rows = result?.results ?? result?.passages ?? [];
  if (!Array.isArray(rows)) return [];
  return rows.slice(0, 6).map((r: any) => ({
    source: String(r.url ?? r.source ?? ""),
    heading: r.title ?? r.heading,
    text: String(r.snippet ?? r.text ?? "").slice(0, 1200),
  })).filter(p => p.source || p.text);
}

export function passagesFromFetch(result: any): Passage[] {
  const rows = result?.results ?? [];
  if (!Array.isArray(rows)) return [];
  return rows.map((r: any) => ({
    source: String(r.url ?? ""),
    heading: r.title,
    text: String(r.text ?? r.content ?? (r.json ? JSON.stringify(r.json) : "")).slice(0, 4000),
  })).filter(p => p.text);
}

export function passagesFromBrowser(result: any, url: string): Passage[] {
  const text = String(result?.text ?? result?.content ?? result?.markdown ?? "").trim();
  if (text) return [{ source: url, heading: "browser", text: text.slice(0, 4000) }];
  // CDP session only: not usable as evidence prose.
  if (result?.cdp_url || result?.session_id) {
    return [{ source: url, heading: "browser-session", text: `Remote browser session opened for ${url} (no extracted text).` }];
  }
  return [];
}

async function defaultLogInference(accountId: string, jobId: string, r: Awaited<ReturnType<typeof chat>>) {
  await sql`INSERT INTO agent_costs (account_id, model, prompt_tokens, completion_tokens, cost_usd, job_ref)
    VALUES (${accountId}, ${r.model}, ${r.promptTokens}, ${r.completionTokens}, ${r.costUsd ?? 0}, ${jobId})`;
}

/**
 * Run one package job. Pays downstream only after the call fits the remaining job budget.
 * Browser is not in the default plan: it runs only when fetch fails or returns a JS shell, and only if it still fits.
 */
export async function runPackageJob(topic: string, paymentKey: string, deps: PipelineDeps) {
  const jobId = randomUUID();
  const revenueUsd = deps.revenueUsd ?? REPORT_PRICE_USD;
  const inferenceReserveUsd = deps.inferenceReserveUsd ?? INFERENCE_RESERVE_USD;
  const budgetUsd = Math.min(deps.supplyBudget ?? supplyBudgetUsd(), +(revenueUsd - inferenceReserveUsd).toFixed(6));
  if (!(budgetUsd > 0)) throw new Error("job supply budget is empty");

  const suppliers = (deps.listSuppliers ?? packageSuppliers)();
  const byId = Object.fromEntries(suppliers.map(s => [s.id, s])) as Record<string, SupplierEndpoint>;
  const search = byId.search;
  const fetchEp = byId.fetch;
  const browser = byId.browser;
  const quoteEp = byId.quote;

  // Preflight: required search+fetch must fit before any payment. Browser stays out until needed.
  const required = [search, fetchEp].filter(Boolean).map(s => ({
    id: s!.id, maxPriceUsd: s!.maxPriceUsd, required: true as const,
  }));
  planCalls(budgetUsd, required); // throws if the profitable default path does not fit

  const inputs: InputCost[] = [];
  let spent = 0;
  let passages: Passage[] = [];
  const receipts: unknown[] = [];
  let usedBrowser = false;
  let usedQuote = false;
  let fetchFailed = false;
  let needsJs = false;

  const buy = async (ep: SupplierEndpoint, input: unknown, step: InputCost["step"], note?: string) => {
    const left = remainingAfter(budgetUsd, spent);
    if (ep.maxPriceUsd > left) {
      throw new Error(`${step} max $${ep.maxPriceUsd} exceeds remaining job budget $${left}`);
    }
    const bought = await deps.marketBuy({
      serviceId: ep.serviceId,
      url: ep.serviceId ? undefined : ep.url,
      method: ep.method,
      input,
      maxPrice: Math.min(ep.maxPriceUsd, left),
      idempotencyKey: `${jobId}:${step}`,
    });
    const cost = costFromReceipt(step, endpointOf(ep), bought, note);
    if (!(cost.amountUsd > 0) && bought.receipt) {
      // settlement_pending: reserve the max so we never overspend on the next call
      cost.amountUsd = Math.min(ep.maxPriceUsd, left);
      cost.note = [note, "amount pending settlement; reserved max"].filter(Boolean).join("; ");
    }
    inputs.push(cost);
    spent = +(spent + cost.amountUsd).toFixed(6);
    remainingAfter(budgetUsd, spent);
    if (bought.receipt) receipts.push(bought.receipt);
    return bought;
  };

  // 1. Search
  let searchBought: any;
  try {
    searchBought = await buy(search, { query: topic, domain_type: "web", purpose: `Evidence for a cited brief on: ${topic}` }, "search");
    passages = passagesFromSearch(searchBought.result);
  } catch (e) {
    const fallback = deps.findFallbackSearch ? await deps.findFallbackSearch() : null;
    if (!fallback) throw e;
    const left = remainingAfter(budgetUsd, spent);
    if (fallback.priceUsd > left) throw new Error(`fallback search $${fallback.priceUsd} exceeds remaining $${left}`);
    searchBought = await deps.marketBuy({
      serviceId: fallback.serviceId,
      input: { query: topic, k: 4 },
      maxPrice: Math.min(fallback.priceUsd, left),
      idempotencyKey: `${jobId}:fallback_search`,
    });
    const cost = costFromReceipt("fallback_search", fallback.url, searchBought, `primary search failed: ${(e as Error).message}`);
    inputs.push(cost);
    spent = +(spent + cost.amountUsd).toFixed(6);
    passages = passagesFromSearch(searchBought.result);
    if (searchBought.receipt) receipts.push(searchBought.receipt);
  }
  if (!passages.length) throw new Error("search returned no evidence");

  // 2. Fetch top URLs into structured text/JSON
  const urls = [...new Set(passages.map(p => p.source).filter(u => /^https?:\/\//i.test(u)))].slice(0, 3);
  if (urls.length && fetchEp) {
    try {
      const fetched = await buy(fetchEp, {
        urls,
        format: "json",
        purpose: `Extract structured facts relevant to: ${topic}. Return clear prose fields when possible.`,
        page_metadata: true,
      }, "fetch");
      const fromFetch = passagesFromFetch(fetched.result);
      if (fromFetch.length) {
        needsJs = fromFetch.every(p => looksLikeJsShell(p.text));
        passages = [...fromFetch, ...passages].slice(0, 8);
      } else {
        fetchFailed = true;
      }
    } catch (e) {
      fetchFailed = true;
      inputs.push({
        step: "fetch", endpoint: endpointOf(fetchEp), amountUsd: 0,
        note: `skipped/failed before or during pay: ${(e as Error).message}`,
      });
    }
  } else {
    fetchFailed = true;
  }

  // 3. Browser only when needed and still inside the remaining budget
  const browserNeeded = !!(browser && urls[0] && (fetchFailed || needsJs));
  if (browserNeeded) {
    const left = remainingAfter(budgetUsd, spent);
    if (browser.maxPriceUsd <= left) {
      try {
        const got = await buy(browser, { url: urls[0], timeout_seconds: 60 }, "browser", fetchFailed ? "fetch failed" : "js shell");
        const extra = passagesFromBrowser(got.result, urls[0]);
        if (extra.length) passages = [...extra, ...passages].slice(0, 8);
        usedBrowser = true;
      } catch (e) {
        inputs.push({
          step: "browser", endpoint: endpointOf(browser), amountUsd: 0,
          note: `browser failed: ${(e as Error).message}`,
        });
      }
    } else {
      inputs.push({
        step: "browser", endpoint: endpointOf(browser), amountUsd: 0,
        note: `needed but skipped: max $${browser.maxPriceUsd} > remaining $${left}`,
      });
    }
  }

  // 4. Uniswap quote: optional, only when the topic asks for a swap/price and the remaining budget fits.
  // A failure is a note in the books, never a failed job.
  const quoteInput = quoteEp ? topicToQuote(topic) : null;
  if (quoteEp && quoteInput) {
    const left = remainingAfter(budgetUsd, spent);
    if (quoteEp.maxPriceUsd <= left) {
      try {
        const got = await buy(quoteEp, quoteInput, "quote");
        const q = got.result ?? {};
        passages = [{
          source: String(q.appUrl ?? appUrl(resolveQuote(quoteInput))), // a real link, never listing:<id>
          heading: "Uniswap quote",
          text: `Uniswap Trading API quote on ${q.chain ?? quoteInput.chain} (${q.routing ?? "CLASSIC"}): ${q.amountIn ?? quoteInput.amount} atomic ${quoteInput.tokenIn} `
            + `-> ${q.amountOut ?? "?"} atomic ${quoteInput.tokenOut}; price impact ${q.priceImpactPct ?? "n/a"}%; gas fee $${q.gasFeeUSD ?? "n/a"}; route ${q.routeString ?? "n/a"}.`,
        }, ...passages].slice(0, 8);
        usedQuote = true;
      } catch (e) {
        inputs.push({ step: "quote", endpoint: endpointOf(quoteEp), amountUsd: 0, note: `quote skipped: ${(e as Error).message}` });
      }
    } else {
      inputs.push({ step: "quote", endpoint: endpointOf(quoteEp), amountUsd: 0, note: `quote skipped: max $${quoteEp.maxPriceUsd} > remaining $${left}` });
    }
  }

  // 5. Compose report (existing LLM step)
  const evidence = passages.map((p, i) => `[${i + 1}] (${p.source}${p.heading ? ` — ${p.heading}` : ""})\n${p.text}`).join("\n\n");
  const chatFn = deps.chatFn ?? chat;
  const out = await chatFn({
    system: "You write short technical briefs. Use only the numbered evidence. Cite with [n] after each claim. 150-250 words. End with a 'Sources' list.",
    user: `Topic: ${topic}\n\nEvidence:\n${evidence}`,
    maxTokens: 700,
  });
  if (deps.logInference) await deps.logInference(jobId, out);
  else await defaultLogInference(deps.accountId, jobId, out);

  const books = summarizeBooks({
    jobId, paymentKey, topic, revenueUsd, inputs,
    inference: { model: out.model, promptTokens: out.promptTokens, completionTokens: out.completionTokens, costUsd: out.costUsd },
  });
  await (deps.save ?? saveJobBooks)(books);

  return {
    jobId, topic, report: out.text,
    citations: passages.map((p, i) => ({ n: i + 1, source: p.source, heading: p.heading })),
    evidenceReceipts: receipts,
    inference: { model: out.model, promptTokens: out.promptTokens, completionTokens: out.completionTokens, costUsd: out.costUsd, onChain: false },
    books,
    pipeline: { usedBrowser, usedQuote, fetchFailed, needsJs, spentUsd: spent, budgetUsd },
  };
}

export type { JobBooks, MarketBuy };
