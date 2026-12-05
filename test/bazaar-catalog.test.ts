import { afterEach, expect, it, vi } from "vitest";
import { getBazaarCatalog, getBazaarMerchant } from "../apps/h402-frontend/lib/bazaar.ts";
import { groupLocalAgents, groupMerchants, listingPrice, mergeCatalog, merchantProfileHref, offerLabel, type Listing } from "../apps/h402-frontend/lib/catalog.ts";

afterEach(() => vi.unstubAllGlobals());

it("loads all Bazaar pages, uses its merchant identity, and merges existing h402 routes", async () => {
  const discovery = (route: string, asset: string, amount: string) => ({
    resource: `https://seller.example/${route}`,
    serviceName: route,
    accepts: [{ asset, amount, payTo: "0.0.1001", network: "hedera:testnet" }],
    extensions: { bazaar: { info: { input: { method: "POST" }, output: { example: { ok: true } } } } },
  });
  const fetch = vi.fn(async (url: URL) => {
    if (url.pathname === "/assets") return Response.json({ networks: [] });
    if (url.pathname === "/api/bazaar") {
      return Response.json({ merchants: [{ payTo: "0.0.1001", name: "Bazaar Seller", payments: 4, iconUrl: "https://seller.example/logo.png" }] });
    }
    const offset = Number(url.searchParams.get("offset"));
    if (url.searchParams.get("network") === "hedera:mainnet") return Response.json({ items: [], pagination: { total: 0, offset } });
    const item = offset === 0 ? discovery("Search", "0.0.429274", "10000") : discovery("Report", "0.0.0", "125000000");
    return Response.json({ items: [item], pagination: { total: 2, offset } });
  });
  vi.stubGlobal("fetch", fetch);
  const bazaar = await getBazaarCatalog();
  expect(bazaar).toMatchObject({ available: true, incomplete: false });
  expect(bazaar.listings.map(listingPrice)).toEqual(["$0.01 USDC", "1.25 HBAR"]);
  expect(bazaar.listings[0]).toMatchObject({ method: "POST", outputExample: { ok: true } });
  const local = { ...bazaar.listings[0], local: { status: "offline" as const, lastOnline: null }, serviceId: "42", merchant: "Local Seller", name: "Local Search" };
  const merged = mergeCatalog(bazaar.listings, [local]);
  expect(merged[0].local?.status).toBe("offline");
  expect(merged.map(listing => listing.name)).toEqual(["Search", "Report"]);
  expect(merged[0]).toMatchObject({ serviceId: "42", merchant: "Bazaar Seller", merchantAlias: "Local Seller" });
  expect(groupMerchants(merged)).toMatchObject([{
    name: "Bazaar Seller", aliases: ["Bazaar Seller", "Local Seller"],
    bazaar: { merchantIcon: "https://seller.example/logo.png", payments: 4 },
  }]);
});

it("keeps self-hosted merchants separate from local agents even when they share the same payout", () => {
  const hosted: Listing = { serviceId: "10", method: "POST", network: "hedera:testnet", payTo: "0.0.1001",
    merchant: "Hosted Seller", description: "", priceUsd: 0.05, url: "https://seller.example/report" };
  const local: Listing = { ...hosted, serviceId: "11", url: "https://api.h402.example/share/route", merchant: "Local Research",
    local: { agentId: "8ba0f56f-13db-4dc3-a533-aca084bb39bc", status: "offline", lastOnline: null } };
  const staleBazaar = { ...hosted, url: local.url, serviceId: "bazaar:1", payTo: "0.0.1002" };
  const anotherShare = { ...local, serviceId: "12", url: `${local.url}-2`, payTo: "0.0.1003" };
  const catalog = mergeCatalog([hosted, staleBazaar], [local, anotherShare]);
  expect(groupMerchants(catalog)).toMatchObject([{ endpoints: [hosted] }]);
  expect(groupLocalAgents(catalog)).toEqual([{ id: local.local!.agentId, name: "Local Research", endpoints: [local, anotherShare] }]);
});

it("preserves the healthy Bazaar network when another feed fails", async () => {
  vi.stubGlobal("fetch", async (url: URL) =>
    url.searchParams.get("network") === "hedera:mainnet"
      ? new Response(null, { status: 503 })
      : Response.json({ items: [], pagination: { total: 0, offset: 0 } }));
  expect(await getBazaarCatalog()).toEqual({ available: true, incomplete: true, listings: [] });
});

it("loads a single merchant's artwork, endpoint, and payment activity", async () => {
  const payTo = "0.0.1001";
  const resource = "https://seller.example/search";
  const logo = "https://seller.example/logo.png";
  const banner = "https://seller.example/banner.png";
  vi.stubGlobal("fetch", vi.fn(async (url: URL) => {
    if (url.pathname === "/assets") return Response.json({ networks: [] });
    expect(url.pathname + url.search).toBe("/api/bazaar/0.0.1001?network=testnet");
    return Response.json({
      merchant: { payTo, name: "Bazaar Seller", iconUrl: logo, bannerUrl: banner, payments: 4, uniquePayers: 3,
        turnover: [{ asset: "0.0.429274", volume: "40000" }] },
      endpoints: [{ resource, method: "GET", accepts: [{ payTo, network: "hedera:testnet", asset: "0.0.429274", amount: "10000" }] }],
      recent: [{ txId: "0.0.1002@1700000000.123456789", asset: "0.0.429274", amount: "10000", resource }],
    });
  }));
  const merchant = await getBazaarMerchant("testnet", payTo);
  expect(merchant).toMatchObject({
    name: "Bazaar Seller", icon: logo, banner, payments: 4, uniquePayers: 3,
    listings: [{ payTo, url: resource, method: "GET" }],
    recent: [{ route: "/search", explorer: "https://hashscan.io/testnet/transaction/0.0.1002%401700000000.123456789" }],
  });
  expect(merchant?.turnover.map(offerLabel)).toEqual(["0.04 USDC"]);
  expect(merchantProfileHref("hedera:testnet", payTo)).toBe("/marketplace/merchants/testnet/0.0.1001");
});
