export const methods = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
export const pageSize = 24;

export type Listing = {
  serviceId: string;
  name?: string | null;
  merchant: string;
  method: string;
  url: string;
  description: string;
  priceUsd: number;
  network: string;
  payTo: string;
  inputSchema?: unknown;
  outputExample?: unknown;
};

export type Merchant = {
  address: string;
  name: string;
  aliases: string[];
  endpoints: Listing[];
  minPrice: number;
  network: string;
};

export type CatalogFilters = {
  view?: "merchants";
  q?: string;
  method?: string;
  wallet?: string;
  sort?: string;
  page?: string;
};

function isListing(value: unknown): value is Listing {
  if (!value || typeof value !== "object") return false;
  const listing = value as Partial<Listing>;
  return typeof listing.priceUsd === "number" && Number.isFinite(listing.priceUsd) &&
    (listing.name == null || typeof listing.name === "string") &&
    [listing.serviceId, listing.merchant, listing.method, listing.url, listing.description,
      listing.network, listing.payTo].every(field => typeof field === "string") &&
    /^\d+$/.test(listing.serviceId!);
}

export async function getCatalog(): Promise<Listing[] | null> {
  try {
    const url = new URL("/listings", process.env.MARKET_API_URL ?? "http://127.0.0.1:4000");
    const limit = 50;
    const signal = AbortSignal.timeout(5000);
    const catalog: Listing[] = [];
    url.searchParams.set("limit", String(limit));

    while (true) {
      const response = await fetch(url, { cache: "no-store", signal });
      if (!response.ok) return null;
      const batch: unknown = await response.json();
      if (!Array.isArray(batch) || !batch.every(isListing)) return null;
      let last = catalog.at(-1)?.serviceId ?? "0";
      for (const listing of batch) {
        // The API cursor is an increasing database ID. Detect stale or repeated pages.
        if (BigInt(listing.serviceId) <= BigInt(last)) return null;
        last = listing.serviceId;
        catalog.push(listing);
      }
      if (batch.length < limit) return catalog;
      url.searchParams.set("after", last);
    }
  } catch {
    return null;
  }
}

export function groupMerchants(listings: Listing[]) {
  const merchants = new Map<string, Merchant>();
  for (const listing of listings) {
    const key = `${listing.network}/${listing.payTo}`;
    const current = merchants.get(key);
    if (current) {
      current.endpoints.push(listing);
      current.minPrice = Math.min(current.minPrice, listing.priceUsd);
      if (!current.aliases.includes(listing.merchant)) current.aliases.push(listing.merchant);
    } else {
      merchants.set(key, {
        address: listing.payTo, name: listing.merchant, aliases: [listing.merchant],
        endpoints: [listing], minPrice: listing.priceUsd, network: listing.network,
      });
    }
  }
  return [...merchants.values()];
}

export function matchesSearch(query: string, fields: string[]) {
  const text = fields.join(" ").toLowerCase();
  return query.toLowerCase().split(/\s+/).every(term => text.includes(term));
}

export function catalogHref(filters: CatalogFilters = {}) {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(filters)) {
    if (value) params.set(name, value);
  }
  return params.size ? `/marketplace?${params}` : "/marketplace";
}

export function endpointTitle(listing: Listing) {
  if (listing.name?.trim()) return listing.name;
  const path = endpointPath(listing);
  const segment = path.split("?")[0].split("/").filter(Boolean).at(-1);
  return segment ? segment.replace(/[-_]+/g, " ").replace(/\b\w/g, character => character.toUpperCase()) : listing.merchant;
}

export function endpointPath(listing: Listing) {
  try {
    const url = new URL(listing.url);
    return url.pathname + url.search;
  } catch {
    return listing.url;
  }
}

export function walletExplorer(network: string, address: string) {
  const environment = network === "hedera:testnet" ? "testnet" : network === "hedera:mainnet" ? "mainnet" : null;
  return environment ? `https://hashscan.io/${environment}/account/${encodeURIComponent(address)}` : null;
}

const priceFormatter = new Intl.NumberFormat("en-US", {
  style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 6,
});

export function priceLabel(price: number) {
  return priceFormatter.format(price);
}
