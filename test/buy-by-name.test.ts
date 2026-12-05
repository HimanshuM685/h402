import { describe, expect, it } from "vitest";
import type { AgentView } from "../packages/shared/src/ens.ts";
import { Refused, checkBuyable, pickRoute } from "../packages/shared/src/buy-by-name.ts";

const agent = (over: Partial<AgentView> = {}, records: Partial<AgentView["records"]> = {}): AgentView => ({
  name: "report.parent.eth", node: "0x00", alias: "0xd92b1b95102ae8c60a63e2056ae471a50a5008d5", accountId: "0.0.11734926",
  records: { context: "# r\n```json\n{\"routes\":[{\"method\":\"POST\",\"url\":\"https://report.example/report\"},{\"method\":\"POST\",\"url\":\"https://report.example/x\"}]}\n```",
    endpoints: { mcp: null, web: null, a2a: null }, status: "active", priceUsd: "0.05", ...records },
  paymentPreference: { raw: null, entries: null, usdcHederaTestnet: true }, accounts: [], registry: null,
  checks: { forward: true, mirror: true, consent: true, registry: false, payment: true }, verified: true, incomplete: false, warnings: [], chainId: 11155111, ...over,
});
const accept = (over = {}) => ({ scheme: "exact", network: "hedera:testnet", asset: "0.0.429274", amount: "50000", payTo: "0.0.11734926", maxTimeoutSeconds: 60, extra: {}, ...over }) as any;

describe("buy by ENS name", () => {
  it("accepts a quote that matches the name", () => {
    expect(checkBuyable(agent(), accept())).toBe(50000n);
    expect(pickRoute(agent(), "/report")).toEqual({ method: "POST", url: "https://report.example/report" });
  });
  it("refuses when identity, status or quote disagree", () => {
    const refuse = (f: () => unknown, re: RegExp) => { expect(f).toThrow(Refused); expect(f).toThrow(re); };
    refuse(() => checkBuyable(agent({ checks: { forward: true, mirror: true, consent: false, registry: false, payment: true } })), /consent/);
    refuse(() => checkBuyable(agent({}, { status: "paused" })), /paused/);
    refuse(() => checkBuyable(agent(), accept({ payTo: "0.0.666" })), /0\.0\.666/);
    refuse(() => checkBuyable(agent(), accept({ amount: "60000" })), /above/);
    refuse(() => checkBuyable(agent(), accept({ asset: "0.0.1" })), /not USDC/);
    refuse(() => checkBuyable(agent({}, { priceUsd: null })), /--max-usd/);
    refuse(() => checkBuyable(agent({}, { priceUsd: "5" }), undefined, 0.05), /above your --max-usd/);
    expect(checkBuyable(agent(), accept(), 1)).toBe(50000n); // advertised 0.05 under the buyer's 1: the lower one caps
    refuse(() => pickRoute(agent(), "/nope"), /does not list/);
    refuse(() => pickRoute(agent()), /2 routes/);
  });
});
