import { MerchantStatus, RefreshAvailability } from "../../components/local-status";
import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { Header } from "../../components/header";
import { ChevronIcon, SearchIcon } from "../../components/icons";
import { Endpoint } from "../../components/endpoint";
import { EnsIdentity } from "../../components/ens-identity";
import { MerchantMark } from "../../components/merchant-mark";
import { MarketplaceViews } from "../../components/marketplace-views";
import { CatalogFilterForm } from "../../components/catalog-filter-form";
import { AuditTrail } from "../../components/audit-trail";
import { getAudit } from "../../lib/audit";
import { LiveActivity } from "../../components/live-activity";
import { JobBooks } from "../../components/job-books";
import { ActivitySkeleton, CatalogSkeleton } from "../../components/loading-skeleton";
import { ArrowLink, PageIntro, SiteFooter } from "../../components/ui";
import { getActivity } from "../../lib/activity";
import { getBooks } from "../../lib/books";
import { bazaarUrl, getBazaarCatalog } from "../../lib/bazaar";
import {
  catalogHref, comparePrices, endpointTitle, getCatalog, groupLocalAgents, groupMerchants, listingPrice, matchesSearch,
  mergeCatalog, merchantProfileHref, methods, pageSize, walletExplorer, type CatalogFilters, type Merchant,
} from "../../lib/catalog";
import { resolveEnsNames, type EnsLookup } from "../../lib/ens";

export const metadata: Metadata = { title: "Marketplace" };

const endpointSorts = { catalog: "Catalog order", name: "Endpoint name", low: "Lowest price", high: "Highest price" };
const merchantSorts = { endpoints: "Most endpoints", name: "Merchant name", low: "Lowest starting price" };

function MerchantEntry({ merchant, ens, sharedPayout }: { merchant: Merchant; ens?: EnsLookup | null; sharedPayout: boolean }) {
  const explorer = walletExplorer(merchant.network, merchant.address);
  const href = merchantProfileHref(merchant.network, merchant.address);
  const network = merchant.network === "hedera:mainnet" ? "mainnet" : "testnet";
  return (
    <div className="merchant-grid merchant-row">
      <div className="merchant-identity">
        <MerchantMark name={merchant.name} address={merchant.address} image={merchant.bazaar?.merchantIcon} />
        <div>
          <Link className="endpoint-title merchant-name" href={href}>{merchant.name}</Link>
          <MerchantStatus states={merchant.endpoints.flatMap(l => l.local ? [l.local.status] : [])} total={merchant.endpoints.length} />
          {merchant.aliases.length > 1 && <p className="merchant-alias">Also listed as {merchant.aliases.slice(1).join(", ")}</p>}
          <EnsIdentity
            name={ens?.name ?? merchant.ensName}
            account={merchant.address}
            alias={ens?.alias}
            verified={ens?.verified}
            network={network}
          />
          {merchant.network === "hedera:mainnet" && <span className="network-chip"> · Mainnet</span>}
        </div>
      </div>
      <div className="merchant-count"><strong>{merchant.endpoints.length}</strong><span> {merchant.endpoints.length === 1 ? "endpoint" : "endpoints"}</span>
        {!sharedPayout && merchant.bazaar?.payments !== undefined && <span className="merchant-payments">{merchant.bazaar.payments} settled {merchant.bazaar.payments === 1 ? "payment" : "payments"}</span>}
      </div>
      <div className="merchant-price"><span className="mobile-from">From </span>{listingPrice(merchant.startingPrice)}</div>
      <div className="merchant-actions">
        {merchant.bazaar?.merchantWebsite && <a href={merchant.bazaar.merchantWebsite} className="merchant-explorer" rel="noreferrer">Website</a>}
        {explorer && <a href={explorer} target="_blank" rel="noreferrer" className="merchant-explorer">HashScan</a>}
        <ArrowLink href={href}><span className="sr-only">{merchant.name}: </span>View endpoints</ArrowLink>
      </div>
    </div>
  );
}

async function ActivitySection() { return <LiveActivity activity={await getActivity()} />; }
async function BooksSection() { return <JobBooks books={await getBooks(10)} />; }

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function Marketplace({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const view = params.view === "merchants" ? "merchants" : undefined;
  const q = typeof params.q === "string" ? params.q.trim().slice(0, 200) : "";
  const wallet = !view && typeof params.wallet === "string" ? params.wallet.trim().slice(0, 120) : "";
  const network = wallet && (params.network === "hedera:mainnet" || params.network === "hedera:testnet") ? params.network : "";
  const method = view ? "" : methods.find(value => value === params.method) ?? "";
  const sortOptions = view ? merchantSorts : endpointSorts;
  const sort = typeof params.sort === "string" && Object.hasOwn(sortOptions, params.sort) ? params.sort : "";
  const requestedPage = typeof params.page === "string" && /^\d{1,7}$/.test(params.page) ? Number(params.page) : 1;
  const filters: CatalogFilters = { view, q, method, wallet, sort, network };
  return (
    <div className="directory">
      <Header page="marketplace" />
      <main className="directory-main marketplace-main" id="main">
        <Suspense key={catalogHref({ ...filters, page: String(requestedPage) })} fallback={<CatalogSkeleton view={view} />}>
          <MarketplaceContent filters={filters} requestedPage={requestedPage} />
        </Suspense>
        <Suspense fallback={<ActivitySkeleton />}><ActivitySection /></Suspense>
        <Suspense fallback={null}><BooksSection /></Suspense>
      </main>
      <SiteFooter />
    </div>
  );
}

async function MarketplaceContent({ filters, requestedPage }: { filters: CatalogFilters; requestedPage: number }) {
  const { view, q = "", wallet = "", network = "", method = "", sort = "" } = filters;
  const sortOptions = view ? merchantSorts : endpointSorts;

  const [local, bazaar, audit] = await Promise.all([getCatalog(), getBazaarCatalog(), getAudit()]);
  const catalog = mergeCatalog(bazaar.listings, local ?? []);
  const available = local !== null || bazaar.available;
  const merchants = groupMerchants(catalog);
  const localAgents = groupLocalAgents(catalog);
  const localPayouts = new Set(catalog.flatMap(l => l.local?.agentId ? [`${l.network}/${l.payTo}`] : []));
  const activeMerchant = wallet ? merchants.find(merchant => merchant.address === wallet && (!network || merchant.network === network)) : undefined;
  const foundEndpoints = view ? [] : catalog.filter(listing =>
    (!method || listing.method === method) && (!wallet || listing.payTo === wallet) &&
    (!network || listing.network === network) &&
    matchesSearch(q, [endpointTitle(listing), listing.method, listing.url, listing.description, listing.merchant,
      listing.merchantAlias ?? "", listing.ensName ?? "", listing.payTo, listing.network]),
  );
  if (sort === "low") foundEndpoints.sort((a, b) => comparePrices(a, b));
  if (sort === "high") foundEndpoints.sort((a, b) => comparePrices(a, b, true));
  if (sort === "name") foundEndpoints.sort((a, b) => endpointTitle(a).localeCompare(endpointTitle(b)));

  const foundMerchants = view ? merchants.filter(merchant => matchesSearch(q, [
    merchant.address, merchant.ensName ?? "", ...merchant.aliases,
  ])) : [];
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
  const searchLabel = view ? "Merchant name, ENS, or payout wallet" : "Endpoint, merchant, ENS, or wallet";

  const pageListings = view ? [] : foundEndpoints.slice(from, from + pageSize);
  const pageMerchants = view ? foundMerchants.slice(from, from + pageSize) : [];
  const ensNames = [
    ...pageListings.map(l => l.ensName),
    ...pageMerchants.map(m => m.ensName),
    activeMerchant?.ensName,
  ].filter((n): n is string => !!n);
  const ensByName = await resolveEnsNames(ensNames);

  return (
    <>
      {catalog.some(l => l.local) && <RefreshAvailability />}
      <PageIntro label={catalog.some(listing => listing.network === "hedera:mainnet") ? "h402 Marketplace" : "h402 Marketplace on Hedera testnet"}
        title={<>Paid APIs your agent <em>can call today.</em></>}
        actions={<ArrowLink href={bazaarUrl} external>Facilitator Bazaar</ArrowLink>}>
        Every endpoint answers with a live x402 quote and pays the Hedera account shown. Search by endpoint, merchant, ENS name, or payout wallet.
      </PageIntro>

      <AuditTrail audit={audit} />

      <section aria-labelledby="catalog-heading" className="catalog">
        <h2 id="catalog-heading" className="sr-only">Marketplace directory</h2>
        <MarketplaceViews active={view ?? "endpoints"} counts={available ? {
          endpoints: catalog.length, merchants: merchants.length, agents: local ? localAgents.length : undefined,
        } : undefined} />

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
          <button className="button button-outline" type="submit">Search</button>
        </CatalogFilterForm>

        <div className="catalog-results" key={view ?? "endpoints"}>
          <div className="catalog-meta">
            <p>{available ? `${total} ${unit}${total === 1 ? "" : "s"}` : "Catalog unavailable"}</p>
            {wallet && (
              <span className="wallet-context">
                <span>{activeMerchant?.name || "Payout wallet"}</span>
                <EnsIdentity
                  name={ensByName.get((activeMerchant?.ensName ?? "").toLowerCase())?.name ?? activeMerchant?.ensName}
                  account={wallet}
                  alias={ensByName.get((activeMerchant?.ensName ?? "").toLowerCase())?.alias}
                  verified={ensByName.get((activeMerchant?.ensName ?? "").toLowerCase())?.verified}
                  network={network === "hedera:mainnet" ? "mainnet" : "testnet"}
                />
              </span>
            )}
            {filtered && <Link href={catalogHref({ view })}>Clear filters</Link>}
          </div>
          {available && bazaar.incomplete && <p className="catalog-source-note">Some Bazaar listings are temporarily unavailable.</p>}
          {local === null && bazaar.available && <p className="catalog-source-note">h402 endpoints, including live local ones, are unavailable right now. Showing Bazaar listings only.</p>}

          {total > 0 ? (
            view ? (
              <div className="catalog-list">
                <div className="merchant-grid catalog-head"><span>Merchant / ENS / payout</span><span>Listings</span><span>Starting price</span><span /></div>
                {pageMerchants.map(merchant => (
                  <MerchantEntry
                    key={`${merchant.network}/${merchant.address}`}
                    merchant={merchant}
                    sharedPayout={localPayouts.has(`${merchant.network}/${merchant.address}`)}
                    ens={merchant.ensName ? ensByName.get(merchant.ensName.toLowerCase()) : null}
                  />
                ))}
              </div>
            ) : (
              <div className="catalog-list">
                <div className="catalog-grid catalog-head">
                  <span>Endpoint</span><span>Route</span><span>Publisher / ENS</span><span>Price per call</span><span />
                </div>
                {pageListings.map(listing => (
                  <Endpoint
                    key={listing.serviceId}
                    listing={listing}
                    ensAlias={listing.ensName ? ensByName.get(listing.ensName.toLowerCase())?.alias : null}
                    ensVerified={listing.ensName ? ensByName.get(listing.ensName.toLowerCase())?.verified : null}
                  />
                ))}
              </div>
            )
          ) : (
            <div className="empty-state">
              <h3>{!available ? "The catalog is temporarily unavailable" : filtered ? `No matching ${unit}s` : `No active ${unit}s yet`}</h3>
              <p>{!available ? "Try loading the directory again." : filtered ? "Try another search or clear the filters." : "Published routes will appear here."}</p>
              {!available && <ArrowLink href={catalogHref(filters)}>Load again</ArrowLink>}
            </div>
          )}

          {pages > 1 && (
            <nav className="pagination" aria-label="Catalog pages">
              <span>Page {currentPage} of {pages}</span>
              {currentPage > 1 && <Link className="button button-outline" href={catalogHref({ ...filters, page: String(currentPage - 1) })}>Previous</Link>}
              {currentPage < pages && <Link className="button button-outline" href={catalogHref({ ...filters, page: String(currentPage + 1) })}>Next</Link>}
            </nav>
          )}
        </div>
      </section>
    </>
  );
}
