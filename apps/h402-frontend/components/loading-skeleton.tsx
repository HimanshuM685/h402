import type { ReactNode } from "react";
import { Header } from "./header";
import { MarketplaceViews } from "./marketplace-views";

type View = "endpoints" | "merchants" | "agents";

function Bar({ width, className = "" }: { width: string; className?: string }) {
  return <span className={`skeleton-bar ${className}`} style={{ width }} />;
}

function Pending({ label, children }: { label: string; children: ReactNode }) {
  return <>
    <span className="sr-only" role="status">{label}</span>
    <div aria-busy="true" aria-hidden="true">{children}</div>
  </>;
}

function CatalogRows({ view, compact = false }: { view: View; compact?: boolean }) {
  if (view === "agents") {
    return <div className="local-agent-list">
      {[0, 1, 2].map(index => <div className="local-agent-row" key={index}>
        <Bar width="38px" className="skeleton-avatar" />
        <div className="skeleton-stack"><Bar width={index === 1 ? "130px" : "165px"} /><Bar width="85px" /></div>
        <Bar width="50px" />
      </div>)}
    </div>;
  }

  const merchant = view === "merchants";
  const grid = merchant ? "merchant-grid" : `catalog-grid${compact ? " merchant-endpoint-grid" : ""}`;
  const row = merchant ? "merchant-row" : "endpoint-summary endpoint";
  return <div className="catalog-list skeleton-catalog">
    <div className={`${grid} catalog-head`}>
      <Bar width="72px" /><Bar width="46px" />{!compact && <Bar width="60px" />}
      <Bar width="50px" />{!merchant && <span />}
    </div>
    {(compact ? [0, 1] : [0, 1, 2, 3]).map(index => <div className={`${grid} ${row}`} key={index}>
      <div className={merchant ? "merchant-identity" : "endpoint-name"}>
        {merchant && <Bar width="38px" className="skeleton-avatar" />}
        <div className="skeleton-stack"><Bar width={index % 2 ? "128px" : "164px"} /><Bar width={index % 2 ? "212px" : "248px"} /></div>
        {!merchant && <div className="mobile-route"><Bar width="100px" /></div>}
      </div>
      {merchant ? <div className="merchant-count"><Bar width="60px" /></div> : <div className="endpoint-route"><Bar width="30px" /><Bar width="72px" /></div>}
      {!merchant && !compact && <div className="endpoint-merchant"><Bar width="93px" /><Bar width="65px" /></div>}
      <div className={merchant ? "merchant-price" : "endpoint-price"}><Bar width="68px" /></div>
      {merchant ? <div className="merchant-actions"><Bar width="91px" /></div> : <Bar width="10px" className="row-chevron" />}
    </div>)}
  </div>;
}

export function CatalogSkeleton({ view = "endpoints", tabs = true }: { view?: View; tabs?: boolean }) {
  return <>
    <div className="page-intro skeleton-intro" aria-hidden="true">
      <div><Bar width="148px" /><Bar width="610px" className="skeleton-title" />
        <Bar width="520px" /><Bar width="325px" /></div>
    </div>
    {tabs && <MarketplaceViews active={view} />}
    <Pending label={`Loading ${tabs ? view : "page"}`}>
      {view !== "agents" && <div className="catalog-form skeleton-filters" data-view={view}>
        <div className="search-field"><Bar width="155px" /></div>
        {view !== "merchants" && <div className="method-filter"><Bar width="70px" /></div>}
        <div className="method-filter sort-filter"><Bar width="78px" /></div>
        <div className="button button-outline"><Bar width="43px" /></div>
      </div>}
      {view !== "agents" && <div className="catalog-meta"><Bar width="90px" /></div>}
      <CatalogRows view={view} />
    </Pending>
  </>;
}

export function DirectoryLoading({ page, view, profile }: {
  page?: "marketplace" | "agents";
  view?: View;
  profile?: "agent" | "merchant";
}) {
  return <div className="directory">
    {page && <Header page={page} />}
    <main className={`directory-main ${profile ? "merchant-profile" : "marketplace-main"}`} id="main">
      {profile ? <Pending label={`Loading ${profile} profile`}>
        <div className="docs-breadcrumb merchant-breadcrumb"><Bar width="170px" /></div>
        {profile === "merchant" ? <div className="merchant-profile-hero">
          <div className="merchant-cover" />
          <div className="merchant-profile-content skeleton-profile-content">
            <Bar width="76px" className="skeleton-avatar merchant-mark-large" /><Bar width="260px" className="skeleton-profile-title" />
            <Bar width="176px" />
          </div>
        </div> : <div className="local-agent-profile-head">
          <Bar width="76px" className="skeleton-avatar merchant-mark-large" />
          <div className="skeleton-stack"><Bar width="118px" /><Bar width="230px" className="skeleton-profile-title" /></div>
        </div>}
        <section className="merchant-profile-section">
          <h2>Endpoints</h2>
          <CatalogRows view="endpoints" compact />
        </section>
      </Pending> : <CatalogSkeleton view={view} tabs={page === "marketplace"} />}
    </main>
  </div>;
}

function MetricsSkeleton({ className }: { className: string }) {
  return <div className={className}>
    {[0, 1, 2].map(index => <div className="skeleton-stack" key={index}><Bar width="78px" /><Bar width="106px" className="skeleton-metric" /></div>)}
  </div>;
}

export function ActivitySkeleton() {
  return <section className="live-activity">
    <div className="live-activity-head"><h2>Live activity</h2></div>
    <Pending label="Loading live activity"><MetricsSkeleton className="activity-totals" /></Pending>
  </section>;
}

export function EarningsSkeleton() {
  return <section className="merchant-profile-section">
    <h2>Agent earnings</h2>
    <Pending label="Loading agent earnings">
      <Bar width="340px" />
      <MetricsSkeleton className="agent-pnl-summary" />
      <div className="agent-pnl-chart skeleton-chart"><Bar width="110px" /></div>
    </Pending>
  </section>;
}
