// Package (report) agent: earns on POST /report, buys tinyx402 search/fetch/(browser-if-needed) with the same
// account, pays inference off-chain, returns a cited report plus per-job books (revenue − inputs − inference).
import express from "express";
import { marketRoutes } from "../../../packages/merchant/src/index.ts";
import { sql } from "../../../packages/shared/src/db.ts";
import { decodePaymentSignatureHeader } from "@x402/core/http";
import { extractTransactionFromPayload, inspectHederaTransaction } from "@x402/hedera";
import { apiHeaders, publicCors } from "../../../packages/shared/src/headers.ts";
import { getJobBooks, listJobBooks } from "./books.ts";
import { REPORT_PRICE_STR, REPORT_PRICE_USD } from "./config.ts";
import { runPackageJob, type MarketBuy } from "./pipeline.ts";

const MARKET = process.env.MARKET_URL ?? "http://localhost:4000";
const TOKEN = process.env.REPORT_AGENT_TOKEN!;
const ACCOUNT = process.env.REPORT_ID!;

async function market(path: string, body?: unknown) {
  const r = await fetch(`${MARKET}${path}`, {
    method: body ? "POST" : "GET",
    headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(120_000),
  });
  const j: any = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`market ${path}: ${j.error ?? r.status}`);
  return j;
}

const marketBuy: MarketBuy = async args => {
  if (args.serviceId) {
    return market("/api/call_service", {
      service_id: args.serviceId, input: args.input, max_price: args.maxPrice, idempotency_key: args.idempotencyKey,
    });
  }
  if (!args.url) throw new Error("serviceId or url required");
  return market("/api/call_url", {
    url: args.url, method: args.method ?? "POST", input: args.input,
    max_price: args.maxPrice, idempotency_key: args.idempotencyKey,
  });
};

async function findFallbackSearch() {
  // Cheapest verified h402 search other than ourselves (legacy supplier path).
  const found: any[] = await market(`/listings?q=${encodeURIComponent("search")}&max_price=${REPORT_PRICE_USD}&verified=1`);
  const searchSvc = found.filter(s => s.payTo !== ACCOUNT && /search/i.test(s.url)).sort((a, b) => a.priceUsd - b.priceUsd)[0];
  return searchSvc ? { serviceId: String(searchSvc.serviceId), url: String(searchSvc.url), priceUsd: Number(searchSvc.priceUsd) } : null;
}

export async function runJob(topic: string, paymentKey: string) {
  return runPackageJob(topic, paymentKey, {
    marketBuy, findFallbackSearch, accountId: ACCOUNT, revenueUsd: REPORT_PRICE_USD,
  });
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
      price: REPORT_PRICE_STR,
      description: "Package agent: cited technical brief; pays tinyx402 search/fetch (browser only if needed) and keeps the margin",
      input: { topic: "How does x402 settlement work on Hedera?" },
      inputSchema: { type: "object", properties: { topic: { type: "string", minLength: 5, maxLength: 200 } }, required: ["topic"] },
      outputExample: {
        report: "... [1] ...",
        citations: [{ n: 1, source: "https://..." }],
        evidenceReceipts: [{ hashscanUrl: "https://hashscan.io/..." }],
        books: { revenueUsd: 0.1, inputCostUsd: 0.025, inferenceUsd: 0.001, marginUsd: 0.074 },
      },
    },
  },
}));

app.get("/", (_req, res) => {
  res.json({
    name: "h402 report agent",
    pay: `POST /report {"topic": "..."} costs ${REPORT_PRICE_STR} in testnet USDC over x402 (Hedera); unpaid requests get a 402 quote`,
    books: "GET /books lists each job's revenue, data costs, inference and margin",
    payTo: ACCOUNT,
  });
});
app.get("/books", async (req, res) => {
  const limit = typeof req.query.limit === "string" ? Number(req.query.limit) : 20;
  res.json(await listJobBooks(Number.isFinite(limit) ? limit : 20));
});
app.get("/books/:jobId", async (req, res) => {
  const row = await getJobBooks(String(req.params.jobId));
  if (!row) return void res.status(404).json({ error: "job not found" });
  res.json(row);
});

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
  try { res.json(await runJob(topic, paymentKey)); }
  catch (e) { res.status(502).json({ error: (e as Error).message }); } // buyer is not charged on failure
});

const port = Number(process.env.REPORT_PORT ?? 4022);
app.listen(port, () => console.log(`package report agent on :${port}, account ${ACCOUNT}, price ${REPORT_PRICE_STR}`));
