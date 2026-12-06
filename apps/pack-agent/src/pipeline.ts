// Pack pipelines. Each buys live catalog listings with this agent's own wallet, inside a budget of price − inference
// reserve, then writes books. Any throw before the response means a 502 and the buyer is not charged.
import { randomUUID } from "node:crypto";
import { chat } from "../../../packages/shared/src/llm.ts";
import type { MarketBuy } from "../../../packages/shared/src/market-buy.ts";
import { resolveQuote, type QuoteInput } from "../../../packages/shared/src/uniswap.ts";
import { costFromReceipt, summarizeBooks, type InputCost } from "../../report-agent/src/books.ts";
import { jobBudgetUsd, remainingAfter } from "../../report-agent/src/budget.ts";
import {
  endpointOf, looksLikeJsShell, passagesFromBrowser, passagesFromFetch, passagesFromSearch, type Passage,
} from "../../report-agent/src/pipeline.ts";
import { INFERENCE_RESERVE_USD, PRICES, packEndpoints, type Endpoint, type Kind, type PackEndpoints } from "./config.ts";
import { publicBooks, savePackBooks, type PackBooks } from "./books.ts";

export type PackDeps = {
  marketBuy: MarketBuy;
  accountId: string;
  chatFn?: typeof chat;
  save?: (books: PackBooks) => Promise<void>;
  endpoints?: PackEndpoints;
  /** Free GETs (public earnings). */
  fetchFn?: typeof fetch;
  marketUrl?: string;
};

type StepName = InputCost["step"];

function makeJob(kind: Kind, deps: PackDeps) {
  const jobId = randomUUID();
  const revenueUsd = PRICES[kind];
  const budgetUsd = jobBudgetUsd(revenueUsd, INFERENCE_RESERVE_USD);
  const inputs: InputCost[] = [];
  const receipts: unknown[] = [];
  let spent = 0;
  const left = () => remainingAfter(budgetUsd, spent);

  async function buy(ep: Endpoint, input: unknown, step: StepName, note?: string) {
    const room = left();
    if (ep.maxPriceUsd > room) throw new Error(`${step} max $${ep.maxPriceUsd} exceeds remaining job budget $${room}`);
    const bought = await deps.marketBuy({
      serviceId: ep.serviceId, url: ep.serviceId ? undefined : ep.url, method: ep.method, input,
      maxPrice: Math.min(ep.maxPriceUsd, room), idempotencyKey: `${jobId}:${step}`,
    });
    const cost = costFromReceipt(step, endpointOf(ep), bought, note);
    if (!(cost.amountUsd > 0) && bought.receipt) {
      cost.amountUsd = Math.min(ep.maxPriceUsd, room); // settlement pending: book the max so the budget never overruns
      cost.note = [note, "amount pending settlement; reserved max"].filter(Boolean).join("; ");
    }
    inputs.push(cost);
    spent = +(spent + cost.amountUsd).toFixed(6);
    left();
    if (bought.receipt) receipts.push(bought.receipt);
    return bought;
  }
  const skip = (ep: Endpoint, step: StepName, note: string) => inputs.push({ step, endpoint: endpointOf(ep), amountUsd: 0, note });

  async function finish(topic: string, paymentKey: string, out: Awaited<ReturnType<typeof chat>> | null) {
    const books: PackBooks = {
      ...summarizeBooks({
        jobId, paymentKey, topic, revenueUsd, inputs,
        inference: out ? { model: out.model, promptTokens: out.promptTokens, completionTokens: out.completionTokens, costUsd: out.costUsd } : null,
      }),
      kind,
    };
    await (deps.save ?? savePackBooks)(books);
    return publicBooks(books);
  }
  return { jobId, buy, skip, left, finish, receipts, get spent() { return spent; }, budgetUsd };
}

const evidenceText = (passages: Passage[]) =>
  passages.map((p, i) => `[${i + 1}] (${p.source}${p.heading ? ` — ${p.heading}` : ""})\n${p.text}`).join("\n\n");
const citations = (passages: Passage[]) => passages.map((p, i) => ({ n: i + 1, source: p.source, heading: p.heading }));
const httpUrls = (passages: Passage[]) => [...new Set(passages.map(p => p.source).filter(u => /^https:\/\//i.test(u)))];

/** Fetch 1–2 URLs; browser only if fetch fails or returns a JS shell and the budget still fits. */
async function gather(job: ReturnType<typeof makeJob>, e: PackEndpoints, urls: string[], purpose: string, browser: boolean) {
  let passages: Passage[] = [];
  let failed = false, jsShell = false;
  if (!urls.length) return passages;
  try {
    const got = await job.buy(e.fetch, { urls, format: "json", purpose, page_metadata: true }, "fetch");
    passages = passagesFromFetch(got.result);
    if (!passages.length) failed = true;
    else jsShell = passages.every(p => looksLikeJsShell(p.text));
  } catch (err) {
    failed = true;
    job.skip(e.fetch, "fetch", `fetch failed: ${(err as Error).message}`);
  }
  if (browser && (failed || jsShell)) {
    if (e.browser.maxPriceUsd > job.left()) job.skip(e.browser, "browser", `needed but skipped: max $${e.browser.maxPriceUsd} > remaining $${job.left()}`);
    else {
      try {
        const got = await job.buy(e.browser, { url: urls[0], timeout_seconds: 60 }, "browser", failed ? "fetch failed" : "js shell");
        passages = [...passagesFromBrowser(got.result, urls[0]), ...passages];
      } catch (err) { job.skip(e.browser, "browser", `browser failed: ${(err as Error).message}`); }
    }
  }
  return passages;
}

// ---------- POST /brief ----------
export type BriefInput = QuoteInput & { question?: string };

/** 422 before payment is claimed. */
export function checkBrief(body: any): BriefInput {
  const { question, ...quote } = body ?? {};
  resolveQuote(quote); // throws status 400 with the reason
  if (question !== undefined && (typeof question !== "string" || question.length > 200)) {
    throw Object.assign(new Error("question must be a string of at most 200 characters"), { status: 400 });
  }
  return { ...quote, ...(question ? { question } : {}) };
}

export async function runBrief(input: BriefInput, paymentKey: string, deps: PackDeps) {
  const e = deps.endpoints ?? packEndpoints();
  const job = makeJob("brief", deps);
  const { question, ...quoteInput } = input;
  const chain = quoteInput.chain ?? "base";

  // 1. The quote is the product: required, bought first.
  const q = (await job.buy(e.quote, quoteInput, "quote")).result ?? {};
  const quotePassage: Passage = {
    source: String(q.appUrl ?? endpointOf(e.quote)), heading: "Uniswap quote",
    text: `Uniswap Trading API quote on ${q.chain ?? chain} (${q.routing ?? "CLASSIC"}): ${q.amountIn ?? quoteInput.amount} atomic ${quoteInput.tokenIn} `
      + `-> ${q.amountOut ?? "?"} atomic ${quoteInput.tokenOut}; price impact ${q.priceImpactPct ?? "n/a"}%; gas fee $${q.gasFeeUSD ?? "n/a"}; route ${q.routeString ?? "n/a"}.`,
  };

  // 2. Context for the pair.
  const query = question ?? `${quoteInput.tokenIn} ${quoteInput.tokenOut} price ${chain} Uniswap`;
  const found = passagesFromSearch((await job.buy(e.search, { query, domain_type: "web", purpose: `Context for a ${query} quote` }, "search")).result);
  const fetched = await gather(job, e, httpUrls(found).slice(0, 2), `Facts relevant to: ${query}`, true);
  const passages = [quotePassage, ...fetched, ...found].slice(0, 8);

  const out = await (deps.chatFn ?? chat)({
    system: "You write short market briefs. The first evidence item is a live Uniswap quote: lead with it, converting atomic amounts using the token decimals you know (ETH/WETH 18, USDC 6). Use only the numbered evidence and cite with [n]. 80-150 words. No investment advice.",
    user: `Question: ${query}\n\nEvidence:\n${evidenceText(passages)}`,
    maxTokens: 400,
  });
  const books = await job.finish(query, paymentKey, out);
  return { kind: "brief" as const, jobId: job.jobId, quote: q, brief: out.text, citations: citations(passages), evidenceReceipts: job.receipts, books };
}

// ---------- POST /spec ----------
// Copied from apps/supplier/src/index.ts (same schema ids the supplier /extract accepts).
export const SCHEMAS: Record<string, { description: string; schema: Record<string, unknown> }> = {
  summary: {
    description: "title, three key points, one-sentence summary",
    schema: { type: "object", additionalProperties: false, required: ["title", "keyPoints", "summary"],
      properties: { title: { type: "string" }, keyPoints: { type: "array", items: { type: "string" } }, summary: { type: "string" } } },
  },
  requirements: {
    description: "normative requirements (MUST/SHOULD) found in a spec section",
    schema: { type: "object", additionalProperties: false, required: ["requirements"],
      properties: { requirements: { type: "array", items: { type: "object", additionalProperties: false, required: ["level", "text"],
        properties: { level: { type: "string", enum: ["MUST", "SHOULD", "MAY"] }, text: { type: "string" } } } } } },
  },
};
const SUPPLIER_HOSTS = new Set(["docs.hedera.com", "raw.githubusercontent.com"]);
export type SpecInput = { schemaId: string; query?: string; documentRef?: string };

export function checkSpec(body: any): SpecInput {
  const schemaId = body?.schemaId ?? "summary";
  const bad = (m: string) => Object.assign(new Error(m), { status: 400 });
  if (!SCHEMAS[schemaId]) throw bad("schemaId must be summary or requirements");
  const { query, documentRef } = body ?? {};
  if (documentRef !== undefined) {
    if (typeof documentRef !== "string" || !(/^corpus:\d{1,6}$/.test(documentRef) || URL.parse(documentRef)?.protocol === "https:")) {
      throw bad("documentRef must be corpus:<id> or an https URL");
    }
    return { schemaId, documentRef };
  }
  if (typeof query !== "string" || query.length < 2 || query.length > 300) throw bad("query (2-300 characters) or documentRef required");
  return { schemaId, query };
}

/** Supplier /extract takes corpus ids and two doc hosts; anything else is fetched and extracted here. */
export const supplierCanExtract = (ref: string) => /^corpus:\d+$/.test(ref) || SUPPLIER_HOSTS.has(URL.parse(ref)?.hostname ?? "");

export async function runSpec(input: SpecInput, paymentKey: string, deps: PackDeps) {
  const e = deps.endpoints ?? packEndpoints();
  const job = makeJob("spec", deps);
  let ref = input.documentRef;
  let sources: { id?: string; source: string; heading?: string }[] = [];

  if (!ref) {
    const hits = (await job.buy(e.corpusSearch, { query: input.query, k: 3 }, "search")).result?.passages ?? [];
    const top = hits.find((h: any) => typeof h?.id === "string" && /^corpus:\d+$/.test(h.id));
    if (!top) throw new Error("search found no matching document");
    ref = String(top.id);
    sources = [{ id: ref, source: String(top.source ?? ""), heading: top.heading }];
  }

  let fields: unknown;
  let out: Awaited<ReturnType<typeof chat>> | null = null;
  if (supplierCanExtract(ref)) {
    const r = (await job.buy(e.extract, { documentRef: ref, schemaId: input.schemaId }, "extract")).result ?? {};
    fields = r.fields;
    if (!sources.length) sources = [{ id: ref.startsWith("corpus:") ? ref : undefined, source: String(r.source ?? ref) }];
  } else {
    const fetched = passagesFromFetch((await job.buy(e.fetch, { urls: [ref], format: "markdown", purpose: "Full text for structured extraction" }, "fetch")).result);
    if (!fetched.length) throw new Error("fetch returned no text");
    const s = SCHEMAS[input.schemaId];
    out = await (deps.chatFn ?? chat)({
      system: `Extract ${s.description} from the document. Use only facts stated in it. Return JSON matching the schema.`,
      user: fetched.map(p => p.text).join("\n\n"), jsonSchema: { name: input.schemaId, schema: s.schema }, maxTokens: 800,
    });
    fields = JSON.parse(out.text);
    sources = [{ source: ref, heading: fetched[0].heading }];
  }
  const books = await job.finish(input.query ?? ref, paymentKey, out);
  return { kind: "spec" as const, jobId: job.jobId, schemaId: input.schemaId, fields, sources, evidenceReceipts: job.receipts, books };
}

// ---------- POST /audit ----------
export type AuditInput = { from: string; to: string };

export function checkAudit(body: any, now = Date.now()): AuditInput {
  const bad = (m: string) => Object.assign(new Error(m), { status: 400 });
  const iso = (v: unknown, fallback: number, k: string) => {
    if (v === undefined) return new Date(fallback).toISOString();
    const t = typeof v === "string" ? Date.parse(v) : NaN;
    if (!Number.isFinite(t)) throw bad(`${k} must be an ISO 8601 datetime`);
    return new Date(t).toISOString();
  };
  const to = iso(body?.to, now, "to");
  const from = iso(body?.from, Date.parse(to) - 7 * 86_400_000, "from");
  if (Date.parse(from) >= Date.parse(to)) throw bad("from must be before to");
  return { from, to }; // any account in the body is ignored: Kashf only states the paying account
}

export async function runAudit(input: AuditInput, paymentKey: string, deps: PackDeps) {
  const e = deps.endpoints ?? packEndpoints();
  const job = makeJob("audit", deps);
  const account = deps.accountId;

  // 1. Kashf statement of this agent's own wallet (Kashf refuses any account other than the payer).
  const kashf = (await job.buy(e.kashf, { account, from: input.from, to: input.to, network: "testnet" }, "statement")).result ?? {};
  const links = kashf.links ?? {};
  const statementPassage: Passage = {
    source: String(links.page ?? endpointOf(e.kashf)), heading: "Kashf statement",
    text: String(kashf.note ?? JSON.stringify(kashf.statement ?? kashf)).slice(0, 4000),
  };

  // 2. Public context on the account.
  const query = `Hedera testnet account ${account} HashScan`;
  const found = passagesFromSearch((await job.buy(e.search, { query, domain_type: "web", purpose: `Public records for ${account}` }, "search")).result);
  const pageUrls = [links.page, `https://hashscan.io/testnet/account/${account}`].filter((u): u is string => typeof u === "string" && /^https:\/\//.test(u));
  const fetched = await gather(job, e, pageUrls.slice(0, 2), `Account activity for ${account}`, false);

  // 3. Free: the market's public 7-day earnings for this payout wallet.
  let earnings: unknown = null;
  if (deps.marketUrl) {
    try {
      const r = await (deps.fetchFn ?? fetch)(`${deps.marketUrl}/public-earnings?account=${encodeURIComponent(account)}`, { signal: AbortSignal.timeout(12_000) });
      if (r.ok) {
        const w: any = await r.json();
        earnings = { sold: w.sold, bought: w.bought, salesUsd: w.salesUsd, supplierUsd: w.supplierUsd, x402PnlUsd: w.x402PnlUsd };
      }
    } catch { /* optional */ }
  }

  const passages = [statementPassage, ...fetched, ...found].slice(0, 8);
  const out = await (deps.chatFn ?? chat)({
    system: "You summarise an agent's books. Item [1] is a Kashf statement: report its external revenue, related-party receipts and costs as stated. "
      + "Never claim independence from a missing link: keep Kashf's caveat that no link found within 3 hops is not proof of independence. "
      + "Use only the evidence and any earnings JSON given; cite with [n]. 80-150 words.",
    user: `Account ${account}, ${input.from} to ${input.to}.\n\nPublic earnings (h402 facilitator, 7 days): ${JSON.stringify(earnings)}\n\nEvidence:\n${evidenceText(passages)}`,
    maxTokens: 400,
  });
  const books = await job.finish(`audit ${account} ${input.from}..${input.to}`, paymentKey, out);
  return {
    kind: "audit" as const, jobId: job.jobId, account, period: { ...input, network: "testnet" },
    kashf: { note: kashf.note ?? null, attest: kashf.attest ?? null, links },
    earnings, brief: out.text, citations: citations(passages), evidenceReceipts: job.receipts, books,
  };
}
