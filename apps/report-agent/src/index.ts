// Paid report agent. Earns on POST /report, buys evidence from catalog services with the same account,
// pays inference (OpenRouter, off-chain, logged to agent_costs), returns a cited report with receipts.
import express from "express";
import { randomUUID } from "node:crypto";
import { marketRoutes } from "../../../packages/merchant/src/index.ts";
import { chat } from "../../../packages/shared/src/llm.ts";
import { sql } from "../../../packages/shared/src/db.ts";
import { SUPPLIER_PRICE_USD } from "../../../packages/shared/src/pins.ts";
import { decodePaymentSignatureHeader } from "@x402/core/http";
import { extractTransactionFromPayload, inspectHederaTransaction } from "@x402/hedera";
import { apiHeaders, publicCors } from "../../../packages/shared/src/headers.ts";

const MARKET = process.env.MARKET_URL ?? "http://localhost:4000";
const TOKEN = process.env.REPORT_AGENT_TOKEN!;
const ACCOUNT = process.env.REPORT_ID!;
const SUPPLY_BUDGET_USD = Number(process.env.REPORT_SUPPLY_MAX_USD || SUPPLIER_PRICE_USD);

async function market(path: string, body?: unknown) {
  const r = await fetch(`${MARKET}${path}`, {
    method: body ? "POST" : "GET",
    headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(120_000),
  });
  const j: any = await r.json();
  if (!r.ok) throw new Error(`market ${path}: ${j.error ?? r.status}`);
  return j;
}

async function logInference(jobId: string, r: Awaited<ReturnType<typeof chat>>) {
  await sql`INSERT INTO agent_costs (account_id, model, prompt_tokens, completion_tokens, cost_usd, job_ref)
    VALUES (${ACCOUNT}, ${r.model}, ${r.promptTokens}, ${r.completionTokens}, ${r.costUsd ?? 0}, ${jobId})`;
}

export async function runJob(topic: string) {
  const jobId = randomUUID();
  // 1. discover: cheapest h402-verified search service other than ourselves (server filters out Bazaar imports)
  const found: any[] = await market(`/listings?q=${encodeURIComponent("search")}&max_price=${SUPPLY_BUDGET_USD}&verified=1`);
  const searchSvc = found.filter(s => s.payTo !== ACCOUNT && /search/i.test(s.url)).sort((a, b) => a.priceUsd - b.priceUsd)[0];
  if (!searchSvc) throw new Error("no affordable search supplier in catalog");

  // 2. buy evidence (idempotency key per job, so a retry never pays twice)
  const bought = await market("/api/call_service", {
    service_id: searchSvc.serviceId, input: { query: topic, k: 4 }, max_price: SUPPLY_BUDGET_USD, idempotency_key: `${jobId}:search`,
  });
  const passages: any[] = bought.result?.passages ?? [];
  if (!passages.length) throw new Error("supplier returned no evidence");

  // 3. write with inference
  const evidence = passages.map((p, i) => `[${i + 1}] (${p.source}${p.heading ? ` - ${p.heading}` : ""})\n${p.text}`).join("\n\n");
  const out = await chat({
    system: "You write short technical briefs. Use only the numbered evidence. Cite with [n] after each claim. 150-250 words. End with a 'Sources' list.",
    user: `Topic: ${topic}\n\nEvidence:\n${evidence}`,
    maxTokens: 700,
  });
  await logInference(jobId, out);

  return {
    jobId, topic, report: out.text,
    citations: passages.map((p, i) => ({ n: i + 1, source: p.source, heading: p.heading })),
    evidenceReceipts: [bought.receipt],
    inference: { model: out.model, promptTokens: out.promptTokens, completionTokens: out.completionTokens, costUsd: out.costUsd, onChain: false },
  };
}

const app = express();
app.disable("x-powered-by");
app.use(apiHeaders);
app.use(publicCors); // before the x402 middleware so preflights never hit the paywall
app.set("trust proxy", 1); // behind Nginx: x402 resource URLs must say https
app.use(express.json({ limit: "10kb" }));
app.use(marketRoutes({
  payTo: ACCOUNT,
  routes: {
    "POST /report": {
      name: "Cited Report",
      price: "$0.05",
      description: "Paid report agent: cited technical brief on a Hedera/x402 topic; buys evidence from catalog suppliers",
      input: { topic: "How does x402 settlement work on Hedera?" },
      inputSchema: { type: "object", properties: { topic: { type: "string", minLength: 5, maxLength: 200 } }, required: ["topic"] },
      outputExample: { report: "... [1] ...", citations: [{ n: 1, source: "https://..." }], evidenceReceipts: [{ hashscanUrl: "https://hashscan.io/..." }] },
    },
  },
}));

app.post("/report", async (req, res) => {
  const topic = req.body?.topic;
  if (typeof topic !== "string" || topic.length < 5) return void res.status(422).json({ error: "topic required" });
  // x402 verified the payment but settles only after we respond. One payment (= one Hedera tx id) funds one job,
  // so replaying the same header across parallel requests cannot make us spend on suppliers/inference N times.
  let paymentKey: string;
  try {
    const payload = decodePaymentSignatureHeader(req.get("payment-signature") ?? "");
    paymentKey = inspectHederaTransaction(extractTransactionFromPayload(payload.payload as any)).transactionId;
  } catch { return void res.status(400).json({ error: "unreadable payment" }); }
  const claimed = await sql`INSERT INTO report_jobs (payment_key) VALUES (${paymentKey}) ON CONFLICT DO NOTHING RETURNING 1`;
  if (!claimed.length) return void res.status(409).json({ error: "this payment already funded a job" });
  try { res.json(await runJob(topic)); }
  catch (e) { res.status(502).json({ error: (e as Error).message }); } // buyer is not charged on failure
});

const port = Number(process.env.REPORT_PORT ?? 4022);
app.listen(port, () => console.log(`report agent on :${port}, account ${ACCOUNT}`));
