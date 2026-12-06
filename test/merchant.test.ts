import { describe, it, expect } from "vitest";
import express from "express";
import { PrivateKey } from "@hiero-ledger/sdk";
import { x402Client, x402HTTPClient } from "@x402/core/client";
import { createClientHederaSigner } from "@x402/hedera";
import { ExactHederaScheme } from "@x402/hedera/exact/client";
import { marketRoutes } from "../packages/merchant/src/index.ts";
import { NETWORK, USDC } from "../packages/shared/src/pins.ts";

function fakeFacilitator() {
  const calls = { verify: 0, settle: 0 };
  return {
    calls,
    getSupported: async () => ({ kinds: [{ x402Version: 2, scheme: "exact", network: NETWORK, extra: { feePayer: "0.0.9510357" } }], extensions: ["bazaar"], signers: {} }),
    verify: async () => { calls.verify++; return { isValid: true, payer: "0.0.1001" }; },
    settle: async () => { calls.settle++; return { success: true, transaction: "0.0.1001@1.1", network: NETWORK, payer: "0.0.1001" }; },
  };
}

async function start(fail: boolean) {
  const fac = fakeFacilitator();
  const app = express();
  app.use(express.json());
  const router = marketRoutes({
    payTo: "0.0.2002",
    facilitator: fac as any,
    challenges: () => ["abc123"],
    routes: { "POST /r": { name: "Public Search", price: "$0.002", description: "t", input: { q: "x" }, inputSchema: { type: "object", properties: { q: { type: "string" } } }, outputExample: { ok: true } } },
  });
  app.use(router);
  app.post("/r", (_req, res) => { fail ? res.status(500).json({ err: 1 }) : res.json({ ok: true }); });
  const srv = app.listen(0);
  await new Promise(r => srv.once("listening", r));
  return { fac, srv, url: `http://127.0.0.1:${(srv.address() as any).port}` };
}

const signer = createClientHederaSigner("0.0.1001", PrivateKey.generateECDSA(), { network: NETWORK });
const http = new x402HTTPClient(new x402Client().register(NETWORK, new ExactHederaScheme(signer)));

async function buy(url: string) {
  const post = (h: Record<string, string> = {}) => fetch(`${url}/r`, { method: "POST", headers: { "content-type": "application/json", ...h }, body: '{"q":"x"}' });
  const first = await post();
  expect(first.status).toBe(402);
  const req = http.getPaymentRequiredResponse(h => first.headers.get(h), await first.json());
  return { req, res: await post(http.encodePaymentSignatureHeader(await http.createPaymentPayload(req))) };
}

describe("@market/merchant", () => {
  it("sells a request once per Idempotency-Key and replays the paid response before any new 402", async () => {
    const { srv, url, fac } = await start(false);
    try {
      const post = (key: string, payment: Record<string, string> = {}, body = '{"q":"x"}') => fetch(`${url}/r`, {
        method: "POST", headers: { "content-type": "application/json", "Idempotency-Key": key, ...payment }, body,
      });
      const key = "retry-verification-same-job";
      const quoteRes = await post(key);
      expect(quoteRes.status).toBe(402);
      const quote = http.getPaymentRequiredResponse(h => quoteRes.headers.get(h), await quoteRes.json());
      const first = await post(key, http.encodePaymentSignatureHeader(await http.createPaymentPayload(quote)));
      expect(first.status).toBe(200);
      expect(await first.json()).toEqual({ ok: true });
      const receipt = first.headers.get("payment-response");
      expect(receipt).toBeTruthy();

      // The client lost the response and retries without paying: same result, no 402, no second settlement.
      const retry = await post(key);
      expect(retry.status).toBe(200);
      expect(retry.headers.get("idempotent-replayed")).toBe("true");
      expect(retry.headers.get("payment-response")).toBe(receipt);
      expect(await retry.json()).toEqual({ ok: true });
      // A retry that signs a fresh payment anyway is not charged either.
      const paidRetry = await post(key, http.encodePaymentSignatureHeader(await http.createPaymentPayload(quote)));
      expect(paidRetry.status).toBe(200);
      expect(paidRetry.headers.get("idempotent-replayed")).toBe("true");
      expect(fac.calls.settle).toBe(1);

      expect((await post(key, {}, '{"q":"other"}')).status).toBe(422);
      // The query string is part of the request too (paid GET routes): never replay ?a=1's answer for ?a=2.
      const withQuery = await fetch(`${url}/r?a=2`, { method: "POST", headers: { "content-type": "application/json", "Idempotency-Key": key }, body: '{"q":"x"}' });
      expect(withQuery.status).toBe(422);
      expect((await post("short")).status).toBe(400);
      // A different key is a different purchase.
      expect((await post("another-job-key-0001")).status).toBe(402);
    } finally { srv.close(); }
  });

  it("keeps no replay when the handler fails, so the retry can pay again", async () => {
    const { srv, url, fac } = await start(true);
    try {
      const post = (payment: Record<string, string> = {}) => fetch(`${url}/r`, {
        method: "POST", headers: { "content-type": "application/json", "Idempotency-Key": "failing-job-key-0001", ...payment }, body: '{"q":"x"}',
      });
      const quoteRes = await post();
      const quote = http.getPaymentRequiredResponse(h => quoteRes.headers.get(h), await quoteRes.json());
      expect((await post(http.encodePaymentSignatureHeader(await http.createPaymentPayload(quote)))).status).toBe(500);
      expect(fac.calls.settle).toBe(0);
      expect((await post()).status).toBe(402);
    } finally { srv.close(); }
  });

  it("quotes pinned asset with bazaar metadata and serves challenge", async () => {
    const { srv, url } = await start(false);
    const { req } = await buy(url);
    expect(req.accepts[0]).toMatchObject({ asset: USDC, amount: "2000", payTo: "0.0.2002", network: NETWORK });
    expect(req.resource.serviceName).toBe("Public Search");
    expect((req.extensions as any)?.bazaar).toBeDefined();
    expect(await (await fetch(`${url}/.well-known/market-challenge`)).text()).toBe("abc123");
    srv.close();
  });

  it("settles only after handler success", async () => {
    const ok = await start(false);
    expect((await buy(ok.url)).res.status).toBe(200);
    expect(ok.fac.calls.settle).toBe(1);
    ok.srv.close();

    const bad = await start(true);
    expect((await buy(bad.url)).res.status).toBe(500);
    expect(bad.fac.calls.verify).toBe(1);
    expect(bad.fac.calls.settle).toBe(0);
    bad.srv.close();
  });
});
