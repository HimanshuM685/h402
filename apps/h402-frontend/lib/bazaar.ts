import { methods, type Listing, type PaymentOffer } from "./catalog";

export const bazaarUrl = "https://hedera.007575.xyz/bazaar";
const origin = new URL(bazaarUrl).origin;
const networks = ["testnet", "mainnet"] as const;
const limit = 100;

type Resource = {
  resource?: string; method?: string; serviceName?: string; description?: string;
  accepts?: { network?: string; payTo?: string; asset?: string; amount?: string }[];
  extensions?: { bazaar?: {
    info?: { input?: { method?: string }; output?: { example?: unknown } };
    schema?: { properties?: { input?: { properties?: { body?: unknown; queryParams?: unknown } } } };
  } };
};
type MerchantProfile = {
  payTo: string; name?: string | null; iconUrl?: string | null; website?: string | null; payments?: number;
};
type Asset = { asset: string; symbol: string; decimals: number };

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

export function bazaarListings(resources: Resource[], merchants: MerchantProfile[], assets: Asset[], network: string) {
  const knownMerchants = new Map(merchants.map(merchant => [merchant?.payTo, merchant]));
  const knownAssets = new Map<string, Asset>([
    ["0.0.0", { asset: "0.0.0", symbol: "HBAR", decimals: 8 }],
    [network === "testnet" ? "0.0.429274" : "0.0.456858", { asset: "", symbol: "USDC", decimals: 6 }],
    ...assets.filter(asset => typeof asset?.symbol === "string" && Number.isInteger(asset.decimals) && asset.decimals >= 0 && asset.decimals <= 255)
      .map(asset => [asset.asset, asset] as const),
  ]);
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
      if (offer?.network !== networkId || !offer.asset || !account.test(offer.asset) || !offer.payTo ||
          !account.test(offer.payTo) || typeof offer.amount !== "string" || !amount.test(offer.amount)) continue;
      const asset = knownAssets.get(offer.asset);
      const payment = { asset: offer.asset, amount: offer.amount, symbol: asset?.symbol, decimals: asset?.decimals };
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
          offers, merchantIcon: publicUrl(merchant?.iconUrl), merchantWebsite: publicUrl(merchant?.website),
          payments: typeof merchant?.payments === "number" ? merchant.payments : undefined,
        },
      });
    }
  }
  return listings;
}

export async function getBazaarCatalog() {
  const signal = AbortSignal.timeout(6500);
  const assets = read<{ networks?: { network: string; assets: Asset[] }[] }>("/assets", signal).catch(() => null);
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
