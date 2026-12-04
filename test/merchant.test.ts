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
