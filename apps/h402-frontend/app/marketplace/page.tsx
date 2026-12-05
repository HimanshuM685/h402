import { MerchantStatus, RefreshAvailability } from "../../components/local-status";
import type { Metadata } from "next";
import Link from "next/link";
import { Header } from "../../components/header";
import { ChevronIcon, SearchIcon } from "../../components/icons";
import { Endpoint } from "../../components/endpoint";
import { MerchantMark } from "../../components/merchant-mark";
import { CatalogFilterForm } from "../../components/catalog-filter-form";
import { AuditTrail } from "../../components/audit-trail";
import { getAudit } from "../../lib/audit";
import { LiveActivity } from "../../components/live-activity";
import { getActivity } from "../../lib/activity";
import { bazaarUrl, getBazaarCatalog } from "../../lib/bazaar";
import {
  catalogHref, comparePrices, endpointTitle, getCatalog, groupMerchants, listingPrice, matchesSearch,
  mergeCatalog, merchantProfileHref, methods, pageSize, walletExplorer, type CatalogFilters, type Merchant,
} from "../../lib/catalog";

export const metadata: Metadata = { title: "Marketplace" };

const endpointSorts = { catalog: "Catalog order", name: "Endpoint name", low: "Lowest price", high: "Highest price" };
const merchantSorts = { endpoints: "Most endpoints", name: "Merchant name", low: "Lowest starting price" };

function MerchantEntry({ merchant }: { merchant: Merchant }) {
  const explorer = walletExplorer(merchant.network, merchant.address);
  const href = merchantProfileHref(merchant.network, merchant.address);
  return (
    <div className="merchant-grid merchant-row">
      <div className="merchant-identity">
        <MerchantMark name={merchant.name} address={merchant.address} image={merchant.bazaar?.merchantIcon} />
        <div>
          <Link className="endpoint-title merchant-name" href={href}>{merchant.name}</Link>
          <MerchantStatus states={merchant.endpoints.flatMap(l => l.local ? [l.local.status] : [])} total={merchant.endpoints.length} />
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
        <Link href={href} className="button button-secondary" aria-label={`View endpoints for ${merchant.name}`}>View endpoints</Link>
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

  const [local, bazaar, audit, activity] = await Promise.all([getCatalog(), getBazaarCatalog(), getAudit(), getActivity()]);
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
      {catalog.some(l => l.local) && <RefreshAvailability />}
      <main className="directory-main marketplace-main" id="main">
        <div className="marketplace-intro">
          <div>
            <p className="network-label"><span />{catalog.some(listing => listing.network === "hedera:mainnet") ? "Hedera" : "Hedera testnet"}</p>
            <h1>Marketplace</h1>
            <p className="directory-description">Browse x402 endpoints and the wallets that receive payment.</p>
          </div>
          <a className="marketplace-source" href={bazaarUrl}>Facilitator Bazaar</a>
        </div>

        <AuditTrail audit={audit} />

        <section aria-labelledby="catalog-heading" className="catalog">
          <h2 id="catalog-heading" className="sr-only">Marketplace directory</h2>
          <nav className="catalog-views" aria-label="Directory view" data-view={view ?? "endpoints"}>
            <Link href={catalogHref()} scroll={false} aria-current={!view ? "page" : undefined}>
              Endpoints {available && <span aria-hidden="true">{catalog.length.toLocaleString("en-US")}</span>}
            </Link>
            <Link href={catalogHref({ view: "merchants" })} scroll={false} aria-current={view ? "page" : undefined}>
              Merchants {available && <span aria-hidden="true">{merchants.length.toLocaleString("en-US")}</span>}
            </Link>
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

          <div className="catalog-results" key={view ?? "endpoints"}>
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
          </div>
        </section>

        <LiveActivity activity={activity} />
      </main>
      <footer className="directory-footer"><Link href="/">h402</Link><span>x402 payments on Hedera</span></footer>
    </div>
  );
}
