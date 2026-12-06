import express from "express";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountPublicEarnings, summarizeJobBooks, type PublicEarningsDeps } from "../apps/market/src/public-agent-earnings.ts";

const REPORT = "0.0.900001", SUPPLIER = "0.0.900002", LISTED = "0.0.900003";
const job = {
  jobId: "job-1", paymentKey: "0.0.5@1700000000.000000001", topic: "hedera x402",
  revenueUsd: 0.5, inputs: [
    { step: "search", endpoint: "s", amountUsd: 0.01, hashscanUrl: "https://hashscan.io/testnet/transaction/a" },
    { step: "fetch", endpoint: "f", amountUsd: 0.02, hashscanUrl: null },
    { step: "quote", endpoint: "q", amountUsd: 0.03, hashscanUrl: "https://hashscan.io/testnet/transaction/b" },
  ],
  inputCostUsd: 0.06, inferenceUsd: 0.04, inference: { model: "m", promptTokens: 1, completionTokens: 2, costUsd: 0.04 }, marginUsd: 0.4,
} as const;

let jobs: { books: any; created_at: string }[] = [];
let down = false;
const deps: PublicEarningsDeps = {
  isListed: async a => a === LISTED,
  resolveName: async n => n === "report.h402agents.eth" ? REPORT : null,
  earnings: async account => {
    if (down) throw new Error("facilitator 502");
    return { account, partial: false, sold: 0, bought: 0, salesUsd: 0, supplierUsd: 0, testSalesUsd: 0, x402PnlUsd: 0, series: [], rows: [] };
  },
  jobBooks: async () => jobs,
};

let base = "";
let server: ReturnType<express.Express["listen"]>;
beforeAll(async () => {
  process.env.REPORT_ID = REPORT;
  process.env.SUPPLIER_ID = SUPPLIER;
  const app = express();
  mountPublicEarnings(app, deps);
  server = app.listen(0);
  await new Promise(r => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());
const get = (q: string) => fetch(`${base}/public-earnings?${q}`);

describe("GET /public-earnings", () => {
  it("refuses unlisted and malformed accounts", async () => {
    expect((await get("account=0.0.123")).status).toBe(404);
    expect((await get("account=abc")).status).toBe(400);
    expect((await get("")).status).toBe(400);
    expect((await get("name=nobody.h402agents.eth")).status).toBe(404);
  });

  it("returns only public fields for a listed account", async () => {
    const r = await get(`account=${LISTED}`);
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("public, max-age=15");
    const body = await r.json();
    expect(Object.keys(body).sort()).toEqual(["account", "bought", "days", "label", "ours", "partial", "rows", "salesUsd",
      "series", "sold", "supplierUsd", "testSalesUsd", "x402PnlUsd"]);
    expect(body).toMatchObject({ ours: false, label: null });
    const text = JSON.stringify(body);
    for (const k of ["paymentKey", "email", "budget", "recordedCostsUsd", "feesHbar", "outsideSalesUsd", "wallet_identities"]) expect(text).not.toContain(k);
  });

  it("attaches books to the report agent only, without paymentKey", async () => {
    jobs = [];
    let body = await (await get("name=report.h402agents.eth")).json();
    expect(body).toMatchObject({ account: REPORT, ours: true, label: "report" });
    expect(body.books).toEqual({ jobs: 0, revenueUsd: 0, costs: { dataUsd: 0, quoteUsd: 0, inferenceUsd: 0 }, marginUsd: 0, recent: [] });

    jobs = [{ books: job, created_at: "2026-12-06T09:00:00.000Z" }];
    body = await (await get(`account=${REPORT}`)).json();
    expect(body.books.recent[0]).toMatchObject({ jobId: "job-1", topic: "hedera x402", createdAt: "2026-12-06T09:00:00.000Z" });
    expect(JSON.stringify(body)).not.toContain("paymentKey");
    expect(JSON.stringify(body)).not.toContain(job.paymentKey);

    body = await (await get(`account=${SUPPLIER}`)).json();
    expect(body).toMatchObject({ ours: true, label: "supplier" });
    expect(body.books).toBeUndefined();
  });

  it("answers 503 when the facilitator is down", async () => {
    down = true;
    expect((await get(`account=${LISTED}`)).status).toBe(503);
    down = false;
  });
});

it("splits report costs into data, quote and inference", () => {
  const s = summarizeJobBooks([{ books: job as any, created_at: "2026-12-06T09:00:00Z" }]);
  expect(s).toMatchObject({ jobs: 1, revenueUsd: 0.5, costs: { dataUsd: 0.03, quoteUsd: 0.03, inferenceUsd: 0.04 }, marginUsd: 0.4 });
  expect(s.recent[0].hashscanUrls).toEqual(["https://hashscan.io/testnet/transaction/a", "https://hashscan.io/testnet/transaction/b"]);
  expect(s.recent[0]).not.toHaveProperty("paymentKey");
});
