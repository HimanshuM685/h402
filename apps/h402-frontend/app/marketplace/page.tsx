import type { Metadata } from "next";
import Link from "next/link";
import { Header } from "../../components/header";
import { ChevronIcon, SearchIcon } from "../../components/icons";
import { CopyButton } from "../../components/copy-button";
import { CatalogFilterForm } from "../../components/catalog-filter-form";
import { bazaarUrl, getBazaarCatalog } from "../../lib/bazaar";
import {
  catalogHref, comparePrices, endpointPath, endpointTitle, getCatalog, groupMerchants, listingPrice, matchesSearch,
  mergeCatalog, methods, offerLabel, pageSize, walletExplorer, type CatalogFilters, type Listing, type Merchant,
} from "../../lib/catalog";

export const metadata: Metadata = { title: "Marketplace" };

const endpointSorts = { catalog: "Catalog order", name: "Endpoint name", low: "Lowest price", high: "Highest price" };
const merchantSorts = { endpoints: "Most endpoints", name: "Merchant name", low: "Lowest starting price" };
const networkLabel = (network: string) => network === "hedera:mainnet" ? "Hedera mainnet" : "Hedera testnet";

function Endpoint({ listing }: { listing: Listing }) {
  const name = endpointTitle(listing);
  const explorer = walletExplorer(listing.network, listing.payTo);

  return (
    <details className="endpoint">
      <summary className="catalog-grid endpoint-summary" aria-label={`Endpoint details for ${name}`}>
        <div className="endpoint-name">
          <span className="endpoint-title">{name}</span>
          <span className="endpoint-description">{listing.description}</span>
          <span className="mobile-route"><span className="method-tag">{listing.method}</span><code>{endpointPath(listing)}</code></span>
        </div>
        <div className="endpoint-route"><span className="method-tag">{listing.method}</span><code>{endpointPath(listing)}</code></div>
        <div className="endpoint-merchant"><span>{listing.merchant}</span><code>{listing.payTo}</code></div>
        <div className="endpoint-price">{listingPrice(listing)}</div>
        <ChevronIcon className="row-chevron" width="17" height="17" />
      </summary>
      <div className="endpoint-details">
        <div className="detail-grid">
          <div className="detail-item">
            <h3>Endpoint URL</h3>
            <div className="detail-value"><code>{listing.url}</code><CopyButton value={listing.url} label={`Copy endpoint URL for ${name}`} /></div>
          </div>
          <div className="detail-item">
            <h3>Payout wallet</h3>
            <div className="detail-value"><code>{listing.payTo}</code><CopyButton value={listing.payTo} label={`Copy payout wallet for ${name}`} /></div>
            <div className="detail-links">
              <Link href={catalogHref({ wallet: listing.payTo, network: listing.network })}>Browse this wallet’s endpoints</Link>
              {explorer && <a href={explorer} target="_blank" rel="noreferrer">View on HashScan</a>}
            </div>
          </div>
          {listing.inputSchema != null && <div className="detail-item"><h3>Request schema</h3><pre>{JSON.stringify(listing.inputSchema, null, 2)}</pre></div>}
          {listing.outputExample != null && <div className="detail-item"><h3>Response example</h3><pre>{JSON.stringify(listing.outputExample, null, 2)}</pre></div>}
          <div className="detail-item">
            <h3>Network and availability</h3>
            <div className="detail-links">
              <span>{networkLabel(listing.network)}</span>
              {listing.bazaar && <a href={bazaarUrl}>Facilitator Bazaar</a>}
            </div>
            <p className="bazaar-status">{listing.serviceId.startsWith("bazaar:") ? "Listed on Bazaar. Available for discovery." : "Available through the h4o2 MCP."}</p>
          </div>
          {listing.bazaar && <div className="detail-item">
            <h3>Bazaar payment options</h3>
            <ul className="bazaar-offers">{listing.bazaar.offers.map(offer =>
              <li key={`${offer.asset}/${offer.amount}`}>{offerLabel(offer)}</li>)}</ul>
          </div>}
        </div>
      </div>
    </details>
  );
}

function MerchantEntry({ merchant }: { merchant: Merchant }) {
  const initials = (merchant.name.match(/[a-z0-9]+/gi) ?? ["H"]).slice(0, 2).map(word => word[0]).join("").toUpperCase();
  const tone = [...merchant.address].reduce((sum, value) => sum + value.charCodeAt(0), 0) % 3;
  const explorer = walletExplorer(merchant.network, merchant.address);
  const href = catalogHref({ wallet: merchant.address, network: merchant.network });
  return (
    <div className="merchant-grid merchant-row">
      <div className="merchant-identity">
        <span className="merchant-mark" data-tone={tone} aria-hidden="true">
          {initials}
          {merchant.bazaar?.merchantIcon && <img src={merchant.bazaar.merchantIcon} width={38} height={38} alt="" loading="lazy" referrerPolicy="no-referrer" />}
        </span>
        <div>
          <Link className="endpoint-title merchant-name" href={href}>{merchant.name}</Link>
          {merchant.aliases.length > 1 && <p className="merchant-alias">Also listed as {merchant.aliases.slice(1).join(", ")}</p>}
          <code>{merchant.address}{merchant.network === "hedera:mainnet" && " · Mainnet"}</code>
        </div>
      </div>
      <div className="merchant-count"><strong>{merchant.endpoints.length}</strong><span> {merchant.endpoints.length === 1 ? "endpoint" : "endpoints"}</span>
        {merchant.bazaar?.payments !== undefined && <span className="merchant-payments">{merchant.bazaar.payments} settled {merchant.bazaar.payments === 1 ? "payment" : "payments"}</span>}
      </div>
      <div className="merchant-price"><span className="mobile-from">From </span>{listingPrice(merchant.startingPrice)}</div>
      <div className="merchant-actions">
        {merchant.bazaar?.merchantWebsite && <a href={merchant.bazaar.merchantWebsite} className="merchant-explorer" rel="noreferrer">Website</a>}
        {explorer && <a href={explorer} target="_blank" rel="noreferrer" className="merchant-explorer">HashScan</a>}
        <Link href={href} className="button button-secondary" aria-label={`Browse endpoints for ${merchant.name}`}>View endpoints</Link>
      </div>
    </div>
  );
}

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function Marketplace({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const view = params.view === "merchants" ? "merchants" : undefined;
  const q = typeof params.q === "string" ? params.q.trim().slice(0, 200) : "";
  const wallet = !view && typeof params.wallet === "string" ? params.wallet.trim().slice(0, 120) : "";
  const network = wallet && (params.network === "hedera:mainnet" || params.network === "hedera:testnet") ? params.network : "";
  const method = view ? "" : methods.find(value => value === params.method) ?? "";
  const sortOptions: Record<string, string> = view ? merchantSorts : endpointSorts;
  const sort = typeof params.sort === "string" && Object.hasOwn(sortOptions, params.sort) ? params.sort : "";
  const requestedPage = typeof params.page === "string" && /^\d{1,7}$/.test(params.page) ? Number(params.page) : 1;
  const filters: CatalogFilters = { view, q, method, wallet, sort, network };

  const [local, bazaar] = await Promise.all([getCatalog(), getBazaarCatalog()]);
  const catalog = mergeCatalog(bazaar.listings, local ?? []);
  const available = local !== null || bazaar.available;
  const merchants = groupMerchants(catalog);
  const activeMerchant = wallet ? merchants.find(merchant => merchant.address === wallet && (!network || merchant.network === network)) : undefined;
  const foundEndpoints = view ? [] : catalog.filter(listing =>
    (!method || listing.method === method) && (!wallet || listing.payTo === wallet) &&
    (!network || listing.network === network) &&
    matchesSearch(q, [endpointTitle(listing), listing.method, listing.url, listing.description, listing.merchant,
      listing.merchantAlias ?? "", listing.payTo, listing.network]),
  );
  if (sort === "low") foundEndpoints.sort((a, b) => comparePrices(a, b));
  if (sort === "high") foundEndpoints.sort((a, b) => comparePrices(a, b, true));
  if (sort === "name") foundEndpoints.sort((a, b) => endpointTitle(a).localeCompare(endpointTitle(b)));

  const foundMerchants = view ? merchants.filter(merchant => matchesSearch(q, [merchant.address, ...merchant.aliases])) : [];
  foundMerchants.sort((a, b) => {
    const name = a.name.localeCompare(b.name);
    if (sort === "name") return name;
    if (sort === "low") return comparePrices(a.startingPrice, b.startingPrice) || name;
    return b.endpoints.length - a.endpoints.length || name;
  });

  const total = view ? foundMerchants.length : foundEndpoints.length;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const currentPage = Math.max(1, Math.min(requestedPage, pages));
  const from = (currentPage - 1) * pageSize;
  const filtered = Boolean(q || method || wallet || sort);
  const unit = view ? "merchant" : "endpoint";
  const searchLabel = view ? "Merchant name or payout wallet" : "Endpoint, merchant, or wallet";

  return (
    <div className="directory">
      <Header page="marketplace" />
      <main className="directory-main" id="main">
        <div className="directory-intro">
          <div>
            <p className="network-label"><span />{catalog.some(listing => listing.network === "hedera:mainnet") ? "Hedera" : "Hedera testnet"}</p>
            <h1>Marketplace</h1>
            <p className="directory-description">Discover paid APIs and merchant wallets from h4o2 and the <a href={bazaarUrl}>facilitator’s Bazaar</a>.</p>
          </div>
          {available && (
            <dl className="catalog-overview" aria-label="Catalog totals">
              <div><dt>Published endpoints</dt><dd>{catalog.length.toLocaleString("en-US")}</dd></div>
              <div><dt>Merchant wallets</dt><dd>{merchants.length.toLocaleString("en-US")}</dd></div>
            </dl>
          )}
        </div>

        <section aria-labelledby="catalog-heading" className="catalog">
          <h2 id="catalog-heading" className="sr-only">Marketplace directory</h2>
          <nav className="catalog-views" aria-label="Directory view">
            <Link href={catalogHref()} aria-current={!view ? "page" : undefined}>Endpoints</Link>
            <Link href={catalogHref({ view: "merchants" })} aria-current={view ? "page" : undefined}>Merchants</Link>
          </nav>

          <CatalogFilterForm view={view ?? "endpoints"} key={`${view}|${q}|${method}|${sort}|${wallet}|${network}`}>
            {view && <input type="hidden" name="view" value={view} />}
            {wallet && <input type="hidden" name="wallet" value={wallet} />}
            {network && <input type="hidden" name="network" value={network} />}
            <label className="search-field">
              <SearchIcon width="20" height="20" />
              <span className="sr-only">{searchLabel}</span>
              <input id="endpoint-search" name="q" defaultValue={q} maxLength={200} type="search" placeholder={searchLabel} />
            </label>
            {!view && <label className="method-filter">
              <span className="sr-only">HTTP method</span>
              <select name="method" defaultValue={method}>
                <option value="">All methods</option>
                {methods.map(value => <option key={value} value={value}>{value}</option>)}
              </select>
              <ChevronIcon width="16" height="16" />
            </label>}
            <label className="method-filter sort-filter">
              <span className="sr-only">Sort results</span>
              <select name="sort" defaultValue={sort}>
                <option value="">{Object.values(sortOptions)[0]}</option>
                {Object.entries(sortOptions).slice(1).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
              <ChevronIcon width="16" height="16" />
            </label>
            <button className="button button-primary" type="submit">Search</button>
          </CatalogFilterForm>

          <div className="catalog-meta">
            <p>{available ? `${total} ${unit}${total === 1 ? "" : "s"}` : "Catalog unavailable"}</p>
            {wallet && <span className="wallet-context"><span>{activeMerchant?.name || "Payout wallet"}</span><code>{wallet}</code></span>}
            {filtered && <Link href={catalogHref({ view })}>Clear filters</Link>}
          </div>
          {available && bazaar.incomplete && <p className="catalog-source-note">Some Bazaar listings are temporarily unavailable.</p>}

          {total > 0 ? (
            view ? (
              <div className="catalog-list">
                <div className="merchant-grid catalog-head"><span>Merchant / payout wallet</span><span>Listings</span><span>Starting price</span><span /></div>
                {foundMerchants.slice(from, from + pageSize).map(merchant => <MerchantEntry key={`${merchant.network}/${merchant.address}`} merchant={merchant} />)}
              </div>
            ) : (
              <div className="catalog-list">
                <div className="catalog-grid catalog-head">
                  <span>Endpoint</span><span>Route</span><span>Merchant / payout wallet</span><span>Price per call</span><span />
                </div>
                {foundEndpoints.slice(from, from + pageSize).map(listing => <Endpoint key={listing.serviceId} listing={listing} />)}
              </div>
            )
          ) : (
            <div className="empty-state">
              <h3>{!available ? "The catalog is temporarily unavailable" : filtered ? `No matching ${unit}s` : `No active ${unit}s yet`}</h3>
              <p>{!available ? "Try loading the directory again." : filtered ? "Try another search or clear the filters." : "Published routes will appear here."}</p>
              {!available && <a className="button button-secondary" href={catalogHref(filters)}>Retry</a>}
            </div>
          )}

          {pages > 1 && (
            <nav className="pagination" aria-label="Catalog pages">
              <span>Page {currentPage} of {pages}</span>
              {currentPage > 1 && <Link className="button button-secondary" href={catalogHref({ ...filters, page: String(currentPage - 1) })}>Previous</Link>}
              {currentPage < pages && <Link className="button button-secondary" href={catalogHref({ ...filters, page: String(currentPage + 1) })}>Next</Link>}
            </nav>
          )}
        </section>
      </main>
      <footer className="directory-footer"><Link href="/">h4o2</Link><span>Hedera for You 2</span></footer>
    </div>
  );
}
