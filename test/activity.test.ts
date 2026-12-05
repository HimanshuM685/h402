import { afterEach, describe, expect, it, vi } from "vitest";
import { summarize, withEnsNames, type LogRow } from "../apps/h402-frontend/lib/activity.ts";
import { agentsFromListings, parentFromAgents, shortId } from "../apps/h402-frontend/lib/ens.ts";
import { groupMerchants } from "../apps/h402-frontend/lib/catalog.ts";

afterEach(() => vi.unstubAllGlobals());

const row = (payer: string, amount: string, ok = true): LogRow => ({
  created_at: "2026-12-04T21:43:31.227Z", ok, kind: "settle", payer, pay_to: "0.0.11734926", amount,
  resource: "https://report.h402.example/report", tx_hash: `0.0.1@${payer}.${amount}`, txUrl: `https://hashscan.io/testnet/transaction/${payer}-${amount}`,
});

describe("live activity", () => {
  it("labels own payers and keeps their spend out of outside revenue", () => {
    const elsewhere = { ...row("0.0.97", "10000"), pay_to: "0.0.555" }; // another merchant on the shared facilitator
    const a = summarize([row("0.0.11734927", "50000"), row("0.0.99", "10000"), row("0.0.98", "10000", false), elsewhere], new Set(["0.0.11734927", "0.0.11734926"]));
    expect(a.count).toBe(2);
    expect(a.revenueOursUsd).toBe(0.05);
    expect(a.revenueOutsideUsd).toBe(0.01);
    expect(a.settlements.map(s => s.label)).toEqual(["ours", "outside"]);
    expect(a.settlements[0].endpoint).toBe("report/report");
    expect(a.settlements[0].payTo).toBe("0.0.11734926");
  });

  it("attaches ENS names from the /ens reverse API without failing open", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: URL | Request | string) => {
      const url = String(input);
      if (url.includes("account=0.0.11734926")) return Response.json({ account: "0.0.11734926", name: "report.parent.eth" });
      if (url.includes("account=0.0.11734927")) return Response.json({ account: "0.0.11734927", name: null });
      if (url.includes("name=report.parent.eth")) {
        return Response.json({ name: "report.parent.eth", alias: "0xd92b1b95102ae8c60a63e2056ae471a50a5008d5", account: "0.0.11734926", verified: true });
      }
      return new Response(null, { status: 500 });
    }));
    const base = summarize([row("0.0.11734927", "50000"), row("0.0.99", "10000")], new Set(["0.0.11734927", "0.0.11734926"]));
    const a = await withEnsNames(base);
    expect(a.settlements[0].payToEns).toBe("report.parent.eth");
    expect(a.settlements[0].payToAlias).toBe("0xd92b1b95102ae8c60a63e2056ae471a50a5008d5");
    expect(a.settlements[0].payerEns).toBeNull();
    expect(a.settlements[1].payerEns).toBeNull();
  });
});

describe("ens display helpers", () => {
  it("shortens 0x addresses and leaves Hedera accounts intact", () => {
    expect(shortId("0.0.11734926")).toBe("0.0.11734926");
    expect(shortId("0xd92b1b95102ae8c60a63e2056ae471a50a5008d5")).toBe("0xd92b…08d5");
  });

  it("builds the agents fleet from listing ensName fields and surfaces merchant ensName", () => {
    const listings = [
      { serviceId: "1", merchant: "Report", method: "POST", url: "https://a/x", description: "d", priceUsd: 0.05, network: "hedera:testnet", payTo: "0.0.1", ensName: "report.parent.eth" },
      { serviceId: "2", merchant: "Supplier", method: "POST", url: "https://b/y", description: "d", priceUsd: 0.01, network: "hedera:testnet", payTo: "0.0.2", ensName: "supplier.parent.eth" },
      { serviceId: "3", merchant: "Plain", method: "GET", url: "https://c/z", description: "d", priceUsd: 0.02, network: "hedera:testnet", payTo: "0.0.3" },
    ];
    expect(agentsFromListings(listings).map(a => a.name)).toEqual(["report.parent.eth", "supplier.parent.eth"]);
    expect(parentFromAgents(["report.parent.eth", "supplier.parent.eth"])).toBe("parent.eth");
    expect(groupMerchants(listings as any).find(m => m.address === "0.0.1")?.ensName).toBe("report.parent.eth");
  });
});
