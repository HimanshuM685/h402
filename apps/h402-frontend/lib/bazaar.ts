import { methods, type Listing, type PaymentOffer } from "./catalog";

export const bazaarUrl = "https://hedera.007575.xyz/bazaar";
const origin = new URL(bazaarUrl).origin;
const networks = ["testnet", "mainnet"] as const;
const limit = 100;

type Resource = {
  resource?: string; method?: string; serviceName?: string; description?: string; iconUrl?: string;
  accepts?: { network?: string; payTo?: string; asset?: string; amount?: string }[];
  extensions?: { bazaar?: {
    info?: { input?: { method?: string }; output?: { example?: unknown } };
    schema?: { properties?: { input?: { properties?: { body?: unknown; queryParams?: unknown } } } };
  } };
};
type MerchantProfile = {
  payTo: string; name?: string | null; iconUrl?: string | null; website?: string | null; payments?: number;
  bannerUrl?: string | null; description?: string | null; uniquePayers?: number;
  lastPaidAt?: string | null; lastVerifiedAt?: string | null;
  turnover?: { asset: string; volume: string }[];
};
type Asset = { asset: string; symbol: string; decimals: number };
type AssetRegistry = { networks?: { network: string; assets: Asset[] }[] };
type RecentPayment = { txId: string; asset: string; amount: string; resource?: string; createdAt?: string };

function publicUrl(value: unknown) {
  if (typeof value !== "string") return;
  const url = URL.parse(value);
  return url?.protocol === "https:" && !url.username && !url.password ? url.href : undefined;
}

async function read<T>(path: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(new URL(path, origin), { next: { revalidate: 30 }, redirect: "error", signal });
  if (!response.ok) throw new Error(`Bazaar HTTP ${response.status}`);
  return response.json() as Promise<T>;
}

async function allResources(network: string, signal: AbortSignal) {
  const resources = new Map<string, Resource>();
  let offset = 0;
  while (true) {
    const page = await read<{ items: Resource[]; pagination: { total: number; offset: number } }>(
      `/discovery/resources?network=hedera%3A${network}&limit=${limit}&offset=${offset}`, signal,
    );
    if (!Array.isArray(page.items) || page.pagination?.offset !== offset || !Number.isSafeInteger(page.pagination.total)) {
      throw new Error("Invalid Bazaar pagination");
    }
    for (const entry of page.items) {
      if (typeof entry?.resource === "string") {
        resources.set(JSON.stringify([entry.resource, entry.method, entry.extensions?.bazaar?.info?.input?.method]), entry);
      }
    }
    offset += page.items.length;
    if (offset >= page.pagination.total) return [...resources.values()];
    if (!page.items.length) throw new Error("Incomplete Bazaar page");
  }
}

const account = /^0\.0\.\d{1,19}$/;
const amount = /^\d{1,19}$/;

function assetsById(assets: Asset[], network: string) {
  return new Map<string, Asset>([
    ["0.0.0", { asset: "0.0.0", symbol: "HBAR", decimals: 8 }],
    [network === "testnet" ? "0.0.429274" : "0.0.456858", { asset: "", symbol: "USDC", decimals: 6 }],
    ...assets.filter(asset => typeof asset?.symbol === "string" && Number.isInteger(asset.decimals) && asset.decimals >= 0 && asset.decimals <= 255)
      .map(asset => [asset.asset, asset] as const),
  ]);
}

function paymentOffer(assets: Map<string, Asset>, assetId: string, atomic: string): PaymentOffer | undefined {
  if (typeof assetId !== "string" || !account.test(assetId) || typeof atomic !== "string" || !amount.test(atomic)) return;
  const asset = assets.get(assetId);
  return { asset: assetId, amount: atomic, symbol: asset?.symbol, decimals: asset?.decimals };
}

export function bazaarListings(resources: Resource[], merchants: MerchantProfile[], assets: Asset[], network: string) {
  const knownMerchants = new Map(merchants.map(merchant => [merchant?.payTo, merchant]));
  const knownAssets = assetsById(assets, network);
  const listings: Listing[] = [];
  const networkId = `hedera:${network}`;
  for (const resource of resources) {
    const url = publicUrl(resource.resource);
    const bazaar = resource.extensions?.bazaar;
    const declaredMethod = resource.method ?? bazaar?.info?.input?.method;
    const method = typeof declaredMethod === "string" && methods.find(value => value === declaredMethod.toUpperCase());
    if (!url || !method || !Array.isArray(resource.accepts)) continue;

    const offersByWallet = new Map<string, PaymentOffer[]>();
    for (const offer of resource.accepts) {
      if (offer?.network !== networkId || !offer.payTo || !account.test(offer.payTo)) continue;
      const payment = paymentOffer(knownAssets, offer.asset ?? "", offer.amount ?? "");
      if (!payment) continue;
      const offers = offersByWallet.get(offer.payTo) ?? [];
      if (!offers.some(existing => existing.asset === payment.asset && existing.amount === payment.amount)) offers.push(payment);
      offersByWallet.set(offer.payTo, offers);
    }
    for (const [payTo, offers] of offersByWallet) {
      const merchant = knownMerchants.get(payTo);
      const usdc = offers.find(offer => offer.symbol === "USDC" &&
        offer.asset === (network === "testnet" ? "0.0.429274" : "0.0.456858"));
      const input = bazaar?.schema?.properties?.input?.properties;
      listings.push({
        serviceId: `bazaar:${network}:${method}:${payTo}:${url}`,
        name: typeof resource.serviceName === "string" ? resource.serviceName : undefined,
        merchant: (typeof merchant?.name === "string" && merchant.name.trim()) || new URL(url).hostname,
        payTo, method, url, network: networkId,
        description: typeof resource.description === "string" ? resource.description : "",
        priceUsd: usdc ? Number(usdc.amount) / 1e6 : null,
        inputSchema: input?.body ?? input?.queryParams, outputExample: bazaar?.info?.output?.example,
        bazaar: {
          offers, merchantIcon: publicUrl(merchant?.iconUrl) ?? publicUrl(resource.iconUrl), merchantWebsite: publicUrl(merchant?.website),
          payments: typeof merchant?.payments === "number" ? merchant.payments : undefined,
        },
      });
    }
  }
  return listings;
}

export async function getBazaarCatalog() {
  const signal = AbortSignal.timeout(6500);
  const assets = read<AssetRegistry>("/assets", signal).catch(() => null);
  const feeds = await Promise.allSettled(networks.map(async network => {
    const [resources, merchants, registry] = await Promise.all([
      allResources(network, signal),
      read<{ merchants?: MerchantProfile[] }>(`/api/bazaar?network=${network}`, signal).catch(() => null),
      assets,
    ]);
    return bazaarListings(resources, merchants?.merchants ?? [],
      registry?.networks?.find(entry => entry.network === network)?.assets ?? [], network);
  }));
  return {
    listings: feeds.flatMap(feed => feed.status === "fulfilled" ? feed.value : []),
    available: feeds.some(feed => feed.status === "fulfilled"),
    incomplete: feeds.some(feed => feed.status === "rejected"),
  };
}

export async function getBazaarMerchant(network: typeof networks[number], address: string) {
  if (!account.test(address)) return null;
  const signal = AbortSignal.timeout(6500);
  const [result, registry] = await Promise.all([
    read<{ merchant: MerchantProfile; endpoints: Resource[]; recent?: RecentPayment[] }>(
      `/api/bazaar/${encodeURIComponent(address)}?network=${network}`, signal,
    ).catch(() => null),
    read<AssetRegistry>("/assets", signal).catch(() => null),
  ]);
  if (result?.merchant?.payTo !== address || !Array.isArray(result.endpoints)) return null;

  const merchant = result.merchant;
  const assets = registry?.networks?.find(entry => entry.network === network)?.assets ?? [];
  const knownAssets = assetsById(assets, network);
  const listings = bazaarListings(result.endpoints, [merchant], assets, network).filter(listing => listing.payTo === address);
  const turnover = (merchant.turnover ?? []).flatMap(row => paymentOffer(knownAssets, row.asset, row.volume) ?? []);
  const recent = (result.recent ?? []).flatMap(row => {
    const payment = paymentOffer(knownAssets, row.asset, row.amount);
    if (!payment || typeof row.txId !== "string" || !/^0\.0\.\d+@\d+\.\d+$/.test(row.txId)) return [];
    const resource = publicUrl(row.resource);
    return [{
      payment, reference: row.txId, date: row.createdAt,
      route: resource ? new URL(resource).pathname : undefined,
      explorer: `https://hashscan.io/${network}/transaction/${encodeURIComponent(row.txId)}`,
    }];
  }).slice(0, 8);
  return {
    listings, turnover, recent,
    name: typeof merchant.name === "string" ? merchant.name.trim() : undefined,
    description: typeof merchant.description === "string" ? merchant.description.trim() : undefined,
    icon: publicUrl(merchant.iconUrl) ?? listings.find(listing => listing.bazaar?.merchantIcon)?.bazaar?.merchantIcon,
    banner: publicUrl(merchant.bannerUrl),
    website: publicUrl(merchant.website),
    payments: typeof merchant.payments === "number" ? merchant.payments : undefined,
    uniquePayers: typeof merchant.uniquePayers === "number" ? merchant.uniquePayers : undefined,
    lastPaidAt: merchant.lastPaidAt,
    lastVerifiedAt: merchant.lastVerifiedAt,
  };
}
