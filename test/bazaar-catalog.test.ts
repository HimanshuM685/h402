import { afterEach, expect, it, vi } from "vitest";
import { getBazaarCatalog } from "../apps/h402-frontend/lib/bazaar.ts";
import { groupMerchants, listingPrice, mergeCatalog } from "../apps/h402-frontend/lib/catalog.ts";

afterEach(() => vi.unstubAllGlobals());

it("loads all Bazaar pages, uses its merchant identity, and merges existing h4o2 routes", async () => {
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
  const local = { ...bazaar.listings[0], serviceId: "42", merchant: "Local Seller", name: "Local Search" };
  const merged = mergeCatalog(bazaar.listings, [local]);
  expect(merged.map(listing => listing.name)).toEqual(["Search", "Report"]);
  expect(merged[0]).toMatchObject({ serviceId: "42", merchant: "Bazaar Seller", merchantAlias: "Local Seller" });
  expect(groupMerchants(merged)).toMatchObject([{
    name: "Bazaar Seller", aliases: ["Bazaar Seller", "Local Seller"],
    bazaar: { merchantIcon: "https://seller.example/logo.png", payments: 4 },
  }]);
});

it("preserves the healthy Bazaar network when another feed fails", async () => {
  vi.stubGlobal("fetch", async (url: URL) =>
    url.searchParams.get("network") === "hedera:mainnet"
      ? new Response(null, { status: 503 })
      : Response.json({ items: [], pagination: { total: 0, offset: 0 } }));
  expect(await getBazaarCatalog()).toEqual({ available: true, incomplete: true, listings: [] });
});
