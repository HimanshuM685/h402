// @market/merchant: put x402 (Hedera exact) payments + Bazaar discovery metadata in front of Express routes,
// and answer the marketplace's route-control challenge.
import { Router } from "express";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { HTTPFacilitatorClient, type FacilitatorClient } from "@x402/core/server";
import { ExactHederaScheme } from "@x402/hedera/exact/server";
import { bazaarResourceServerExtension, declareDiscoveryExtension } from "@x402/extensions/bazaar";
import { FACILITATOR_URL, NETWORK } from "../../shared/src/pins.ts";

export type PaidRoute = {
  name?: string; // Display name in the public marketplace
  price: string; // "$0.002" (USD, settles in pinned testnet USDC)
  description: string;
  input: Record<string, unknown>; // example input
  inputSchema: Record<string, unknown>; // JSON Schema (properties/required)
  outputExample: unknown;
};

export type MarketRoutesConfig = {
  payTo: string; // Hedera account receiving USDC, must be associated with USDC
  routes: Record<string, PaidRoute>; // key: "POST /search"
  challenges?: () => string[]; // marketplace challenge strings to serve; default env MARKET_CHALLENGE (comma list)
  facilitator?: FacilitatorClient; // default: HTTP facilitator at FACILITATOR_URL
};

export function marketRoutes(cfg: MarketRoutesConfig): Router {
  const server = new x402ResourceServer(cfg.facilitator ?? new HTTPFacilitatorClient({ url: FACILITATOR_URL }))
    .register(NETWORK, new ExactHederaScheme())
    .registerExtension(bazaarResourceServerExtension);

  const routes = Object.fromEntries(Object.entries(cfg.routes).map(([key, r]) => [key, {
    accepts: [{ scheme: "exact", price: r.price, network: NETWORK, payTo: cfg.payTo }],
    serviceName: r.name?.trim().slice(0, 120) || undefined,
    description: r.description,
    mimeType: "application/json",
    extensions: declareDiscoveryExtension({
      bodyType: "json",
      input: r.input,
      inputSchema: r.inputSchema,
      output: { example: r.outputExample },
    } as any),
  }]));

  const challenges = cfg.challenges ?? (() => (process.env.MARKET_CHALLENGE ?? "").split(",").filter(Boolean));
  const router = Router();
  router.get("/.well-known/market-challenge", (_req, res) => { res.type("text/plain").send(challenges().join("\n")); });
  router.use(paymentMiddleware(routes as any, server));
  return router;
}
