// Pack agent: one wallet (PACK_ID) selling three composite routes. Each job buys live catalog listings with the same
// wallet and keeps the margin: /brief (Uniswap quote + context), /spec (Hedera/x402 docs as fields), /audit (Kashf
// statement of this wallet). One payment funds one job; any failure is a 502, so the buyer is not charged.
import express from "express";
import { decodePaymentSignatureHeader } from "@x402/core/http";
import { extractTransactionFromPayload, inspectHederaTransaction } from "@x402/hedera";
import { marketRoutes } from "../../../packages/merchant/src/index.ts";
import { sql } from "../../../packages/shared/src/db.ts";
import { apiHeaders, publicCors } from "../../../packages/shared/src/headers.ts";
import { marketClient } from "../../../packages/shared/src/market-buy.ts";
import { QUOTE_INPUT_SCHEMA } from "../../../packages/shared/src/uniswap.ts";
import { getPackBooks, listPackBooks } from "./books.ts";
import { priceStr, type Kind } from "./config.ts";
import { checkAudit, checkBrief, checkSpec, runAudit, runBrief, runSpec, SCHEMAS, type PackDeps } from "./pipeline.ts";

const MARKET = process.env.MARKET_URL ?? "http://localhost:4000";
const ACCOUNT = process.env.PACK_ID!;
const deps: PackDeps = { marketBuy: marketClient(MARKET, process.env.PACK_AGENT_TOKEN!).marketBuy, accountId: ACCOUNT, marketUrl: MARKET };
const booksOut = { revenueUsd: 0, inputCostUsd: 0, inferenceUsd: 0, marginUsd: 0 };

const app = express();
app.disable("x-powered-by");
app.use(apiHeaders);
app.use(publicCors); // before the x402 middleware so preflights never hit the paywall
app.set("trust proxy", 1); // behind Nginx: x402 resource URLs must say https
app.use(express.json({ limit: "10kb" }));
app.use(marketRoutes({
  payTo: ACCOUNT,
  routes: {
    "POST /brief": {
      name: "Pair Brief",
      price: priceStr("brief"),
      description: "Pack agent: buys a Uniswap quote for the pair, then tinyx402 search/fetch for context, and returns the quote with a short cited brief",
      input: { tokenIn: "ETH", tokenOut: "USDC", amount: "1000000000000000000", chain: "base", question: "What is the price of 1 ETH in USDC?" },
      inputSchema: {
        ...QUOTE_INPUT_SCHEMA,
        properties: { ...QUOTE_INPUT_SCHEMA.properties, question: { type: "string", maxLength: 200 } },
      },
      outputExample: { kind: "brief", quote: { amountOut: "3500000000", appUrl: "https://app.uniswap.org/swap?..." }, brief: "... [1][2]", citations: [{ n: 1, source: "https://..." }], books: { ...booksOut, revenueUsd: 0.08 } },
    },
    "POST /spec": {
      name: "Spec Extract",
      price: priceStr("spec"),
      description: "Pack agent: structured summary or MUST/SHOULD requirements from Hedera and x402 docs; buys h402 supplier search/extract",
      input: { query: "What must a facilitator do for the Hedera exact scheme?", schemaId: "requirements" },
      inputSchema: {
        type: "object",
        properties: {
          schemaId: { type: "string", enum: Object.keys(SCHEMAS), default: "summary" },
          query: { type: "string", minLength: 2, maxLength: 300 },
          documentRef: { type: "string", description: "corpus:<id> or an https URL" },
        },
      },
      outputExample: { kind: "spec", schemaId: "requirements", fields: { requirements: [{ level: "MUST", text: "..." }] }, sources: [{ id: "corpus:12", source: "https://docs.hedera.com/..." }], books: { ...booksOut, revenueUsd: 0.05 } },
    },
    "POST /audit": {
      name: "Agent Audit",
      price: priceStr("audit"),
      description: "Pack agent: buys a Kashf statement of its own wallet, adds HashScan context and public earnings, and returns a short brief",
      input: { from: "2026-12-01T00:00:00Z", to: "2026-12-06T15:00:00Z" },
      inputSchema: { type: "object", properties: { from: { type: "string", description: "ISO 8601" }, to: { type: "string", description: "ISO 8601" } } },
      outputExample: { kind: "audit", account: "0.0.x", kashf: { note: "...", links: { page: "https://kashf.dev/..." } }, brief: "... [1]", books: { ...booksOut, revenueUsd: 0.18 } },
    },
  },
}));

app.get("/", (_req, res) => {
  res.json({
    name: "h402 pack agent",
    pay: {
      "POST /brief": `${priceStr("brief")}: {"tokenIn","tokenOut","amount","chain"?,"question"?}`,
      "POST /spec": `${priceStr("spec")}: {"schemaId"?: "summary"|"requirements", "query" | "documentRef"}`,
      "POST /audit": `${priceStr("audit")}: {"from"?, "to"?} (Kashf statement of this agent's wallet)`,
    },
    note: "Testnet USDC over x402 (Hedera); unpaid requests get a 402 quote",
    books: "GET /books lists each job's revenue, input costs, inference and margin",
    payTo: ACCOUNT,
  });
});
app.get("/books", async (req, res) => {
  const limit = typeof req.query.limit === "string" ? Number(req.query.limit) : 20;
  res.json(await listPackBooks(Number.isFinite(limit) ? limit : 20));
});
app.get("/books/:jobId", async (req, res) => {
  const row = await getPackBooks(String(req.params.jobId));
  if (!row) return void res.status(404).json({ error: "job not found" });
  res.json(row);
});

function route<I>(kind: Kind, check: (body: any) => I, run: (input: I, paymentKey: string, deps: PackDeps) => Promise<unknown>) {
  app.post(`/${kind}`, async (req, res) => {
    let input: I;
    try { input = check(req.body); }
    catch (e) { return void res.status(422).json({ error: (e as Error).message }); }
    // x402 verified the payment but settles only after we respond: one Hedera tx id funds one job.
    let paymentKey: string;
    try {
      const payload = decodePaymentSignatureHeader(req.get("payment-signature") ?? "");
      paymentKey = inspectHederaTransaction(extractTransactionFromPayload(payload.payload as any)).transactionId;
    } catch { return void res.status(400).json({ error: "unreadable payment" }); }
    const claimed = await sql`INSERT INTO pack_jobs (payment_key, kind) VALUES (${paymentKey}, ${kind}) ON CONFLICT DO NOTHING RETURNING 1`;
    if (!claimed.length) return void res.status(409).json({ error: "this payment already funded a job" });
    try { res.json(await run(input, paymentKey, deps)); }
    catch (e) { res.status(502).json({ error: (e as Error).message }); } // buyer is not charged on failure
  });
}
route("brief", checkBrief, runBrief);
route("spec", checkSpec, runSpec);
route("audit", body => checkAudit(body), runAudit);

const port = Number(process.env.PACK_PORT ?? 4024);
app.listen(port, () => console.log(`pack agent on :${port}, account ${ACCOUNT}, /brief ${priceStr("brief")} /spec ${priceStr("spec")} /audit ${priceStr("audit")}`));
