export const methods = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
export const pageSize = 24;

export type PaymentOffer = { asset: string; amount: string; symbol?: string; decimals?: number };

export type Listing = {
  serviceId: string;
  local?: { status: "online" | "offline" | "paused"; lastOnline: string | null; agentId?: string };
  name?: string | null;
  ensName?: string | null; // agent name under the h402 ENS parent (Sepolia), when one was published
  merchant: string;
  merchantAlias?: string;
  method: string;
  url: string;
  description: string;
  priceUsd: number | null;
  network: string;
  payTo: string;
  inputSchema?: unknown;
  outputExample?: unknown;
  bazaar?: {
    offers: PaymentOffer[];
    merchantIcon?: string;
    merchantWebsite?: string;
    payments?: number;
  };
};

export type Merchant = {
  address: string;
  name: string;
  aliases: string[];
  ensName?: string | null;
  endpoints: Listing[];
  startingPrice: Listing;
  network: string;
  bazaar?: Listing["bazaar"];
};

export type CatalogFilters = {
  view?: "merchants";
  q?: string;
  method?: string;
  wallet?: string;
  network?: string;
  sort?: string;
  page?: string;
};

function isListing(value: unknown): value is Listing {
  if (!value || typeof value !== "object") return false;
  const listing = value as Partial<Listing>;
  return typeof listing.priceUsd === "number" && Number.isFinite(listing.priceUsd) &&
    (listing.name == null || typeof listing.name === "string") &&
    (listing.ensName == null || typeof listing.ensName === "string") &&
    [listing.serviceId, listing.merchant, listing.method, listing.url, listing.description,
      listing.network, listing.payTo].every(field => typeof field === "string") &&
    /^\d+$/.test(listing.serviceId!);
}

export async function getCatalog(query?: string): Promise<Listing[] | null> {
  try {
    const url = new URL("/listings", process.env.MARKET_API_URL || "https://api.h402.007575.xyz");
    const limit = 50;
    const signal = AbortSignal.timeout(5000);
    const catalog: Listing[] = [];
    url.searchParams.set("limit", String(limit));
    if (query) url.searchParams.set("q", query);

    while (true) {
      const response = await fetch(url, { next: { revalidate: 30 }, signal }); // 30 s cache: page views do not each wake the database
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

export function mergeCatalog(bazaar: Listing[], local: Listing[]) {
  const routeKey = (listing: Listing) => JSON.stringify([listing.network, listing.method, listing.url]);
  const key = (listing: Listing) => JSON.stringify([listing.network, listing.method, listing.url, listing.payTo]);
  const merged = new Map(bazaar.map(listing => [key(listing), listing]));
  const connectorRoutes = new Set(local.filter(listing => listing.local?.agentId).map(routeKey));
  for (const [id, listing] of merged) {
    if (connectorRoutes.has(routeKey(listing))) merged.delete(id); // Bazaar can still advertise an earlier payee or publisher label.
  }
  for (const listing of local) {
    const dedupeKey = key(listing);
    const published = merged.get(dedupeKey);
    merged.set(dedupeKey, published ? {
      ...listing,
      merchant: published.merchant,
      merchantAlias: published.merchant !== listing.merchant ? listing.merchant : undefined,
      name: published.name ?? listing.name,
      description: published.description || listing.description,
      inputSchema: listing.inputSchema ?? published.inputSchema,
      outputExample: listing.outputExample ?? published.outputExample,
      bazaar: published.bazaar,
    } : listing);
  }
  return [...merged.values()];
}

export function groupMerchants(listings: Listing[]) {
  const merchants = new Map<string, Merchant>();
  for (const listing of listings) {
    if (listing.local?.agentId) continue;
    const key = `${listing.network}/${listing.payTo}`;
    const current = merchants.get(key);
    const aliases = [listing.merchant, ...(listing.merchantAlias ? [listing.merchantAlias] : [])];
    if (current) {
      current.endpoints.push(listing);
      if (comparePrices(listing, current.startingPrice) < 0) current.startingPrice = listing;
      current.bazaar ??= listing.bazaar;
      current.ensName ??= listing.ensName ?? null;
      for (const alias of aliases) if (!current.aliases.includes(alias)) current.aliases.push(alias);
    } else {
      merchants.set(key, {
        address: listing.payTo, name: listing.merchant, aliases,
        ensName: listing.ensName ?? null,
        endpoints: [listing], startingPrice: listing, network: listing.network, bazaar: listing.bazaar,
      });
    }
  }
  return [...merchants.values()];
}

export function groupLocalAgents(listings: Listing[]) {
  const groups = new Map<string, { id: string; name: string; endpoints: Listing[] }>();
  for (const listing of listings) {
    const id = listing.local?.agentId;
    if (!id) continue;
    const agent = groups.get(id);
    if (agent) agent.endpoints.push(listing);
    else groups.set(id, { id, name: listing.merchant, endpoints: [listing] });
  }
  return [...groups.values()];
}

export const localAgentHref = (id: string) => `/agents/local/${encodeURIComponent(id)}`;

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

export function merchantProfileHref(network: string, address: string) {
  const environment = network === "hedera:mainnet" ? "mainnet" : "testnet";
  return `/marketplace/merchants/${environment}/${encodeURIComponent(address)}`;
}

export const networkLabel = (network: string) => network === "hedera:mainnet" ? "Hedera mainnet" : "Hedera testnet";

export function endpointTitle(listing: Listing) {
  if (listing.name?.trim()) return listing.name;
  const path = endpointPath(listing);
  const segment = path.split("?")[0].split("/").filter(Boolean).at(-1);
  return segment ? segment.replace(/[-_]+/g, " ").replace(/\b\w/g, character => character.toUpperCase()) : listing.merchant;
}

/** Table label for a route. Local share IDs are shortened; the details panel shows the full URL. */
export function displayPath(listing: Listing) {
  return endpointPath(listing).replace(/^\/share\/([0-9a-f]{8})-[0-9a-f-]{27}$/, "/share/$1…");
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

export function offerLabel(offer: PaymentOffer) {
  if (offer.decimals === undefined) return `${offer.amount} base units · ${offer.asset}`;
  const value = offer.amount.padStart(offer.decimals + 1, "0");
  const fraction = offer.decimals ? value.slice(-offer.decimals).replace(/0+$/, "") : "";
  const whole = offer.decimals ? value.slice(0, -offer.decimals) : value;
  return `${whole}${fraction ? `.${fraction}` : ""} ${offer.symbol ?? offer.asset}`;
}

export function listingPrice(listing: Listing) {
  if (listing.priceUsd !== null) return `${priceLabel(listing.priceUsd)} USDC`;
  const offer = listing.bazaar?.offers[0];
  return offer ? offerLabel(offer) : "Price unavailable";
}

export function comparePrices(a: Listing, b: Listing, descending = false) {
  if (a.priceUsd === null || b.priceUsd === null) {
    if (a.priceUsd !== b.priceUsd) return a.priceUsd === null ? 1 : -1;
    const first = a.bazaar?.offers[0], second = b.bazaar?.offers[0];
    if (!first || !second) return 0;
    if (first.asset !== second.asset || a.network !== b.network) return a.network.localeCompare(b.network) || first.asset.localeCompare(second.asset);
    const delta = BigInt(first.amount) - BigInt(second.amount);
    return (delta > 0n ? 1 : delta < 0n ? -1 : 0) * (descending ? -1 : 1);
  }
  return (descending ? -1 : 1) * (a.priceUsd - b.priceUsd);
}
