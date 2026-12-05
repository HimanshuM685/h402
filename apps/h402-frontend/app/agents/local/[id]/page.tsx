import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { Endpoint } from "../../../../components/endpoint";
import { Header } from "../../../../components/header";
import { RefreshAvailability } from "../../../../components/local-status";
import { MerchantMark } from "../../../../components/merchant-mark";
import { SiteFooter } from "../../../../components/ui";
import { getLocalAgentData, type LocalAgent, type PublicEarnings, type PublicWalletEarnings } from "../../../../lib/local-agents";

export const metadata: Metadata = { title: "Local agent profile" };
const amount = new Intl.NumberFormat("en-US", { maximumFractionDigits: 6 });
const dayLabel = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const date = (iso: string) => dayLabel.format(new Date(iso));
const money = (usd: number) => `${amount.format(usd)} USDC`;

function PnlChart({ series }: { series: PublicWalletEarnings["series"] }) {
  const values = [0, ...series.map(point => point.pnlUsd)];
  const low = Math.min(...values), high = Math.max(...values);
  const top = high === low ? 1 : high;
  const y = (value: number) => 14 + (top - value) / (top - low) * 124;
  const points = values.map((value, i) => [4 + 632 * i / (values.length - 1), y(value)] as const);
  const path = points.map(([x, h], i) => i ? `H${x}V${h}` : `M${x} ${h}`).join(" ");
  return <>
    <figure className="agent-pnl-chart">
      <figcaption>Cumulative x402 P&amp;L</figcaption>
      <svg viewBox="0 0 640 152" preserveAspectRatio="none" role="img" aria-label="Seven-day cumulative x402 profit and loss, with a horizontal zero line">
        <line x1="4" x2="636" y1={y(0)} y2={y(0)} className="pnl-zero" />
        <path d={path} fill="none" className="pnl-line" vectorEffect="non-scaling-stroke" />
      </svg>
      <div className="agent-pnl-axis"><span>{date(series[0].day)} UTC</span><span>Zero line</span><span>{date(series.at(-1)!.day)} UTC</span></div>
    </figure>
    <details className="agent-pnl-days">
      <summary>Cumulative totals by day</summary>
      <dl>{series.map(point => <div key={point.day}><dt>{date(point.day)} UTC</dt><dd>{money(point.pnlUsd)}</dd></div>)}</dl>
    </details>
  </>;
}

function WalletEarnings({ wallet }: { wallet: PublicWalletEarnings }) {
  return <section className="agent-wallet-earnings">
    <h3>Payout wallet <a href={`https://hashscan.io/testnet/account/${wallet.account}`} rel="noreferrer"><code>{wallet.account}</code></a></h3>
    {wallet.partial ? <p className="agent-note">The facilitator returned an incomplete history. The latest receipts are shown below.</p> : <>
      <dl className="agent-pnl-summary">
        <div><dt>x402 P&amp;L</dt><dd data-positive={wallet.x402PnlUsd !== null && wallet.x402PnlUsd > 0}>{wallet.x402PnlUsd === null ? "—" : money(wallet.x402PnlUsd)}</dd></div>
        <div><dt>Sales · {wallet.sold} {wallet.sold === 1 ? "call" : "calls"}</dt><dd>{money(wallet.salesUsd)}</dd></div>
        <div><dt>x402 spend · {wallet.bought} {wallet.bought === 1 ? "call" : "calls"}</dt><dd>{money(wallet.supplierUsd)}</dd></div>
      </dl>
      {wallet.sold || wallet.bought ? <PnlChart series={wallet.series} /> : <p className="agent-note">No settled x402 activity in this period.</p>}
      {wallet.testSalesUsd > 0 && <p className="agent-note">Sales include {money(wallet.testSalesUsd)} from known project test accounts.</p>}
    </>}
    {wallet.rows.length > 0 && <details className="agent-pnl-days" open>
      <summary>Recent x402 settlements</summary>
      <ul className="catalog-list merchant-receipts">{wallet.rows.map(row => <li key={row.hashscanUrl}>
        <div>
          <strong>{row.kind === "sale" ? "+" : "−"}{money(row.amountUsd)}</strong>
          <span>{row.test ? "Test sale" : row.kind === "sale" ? "Sale" : "Supplier payment"}</span>
          <time dateTime={new Date(row.at).toISOString()}>{dayLabel.format(row.at)} UTC</time>
        </div>
        <a href={row.hashscanUrl} rel="noreferrer">View on HashScan</a>
      </li>)}</ul>
    </details>}
  </section>;
}

async function Earnings({ id }: { id: string }) {
  const data = await getLocalAgentData<PublicEarnings>(id, "/earnings");
  return <section className="merchant-profile-section" aria-labelledby="agent-earnings-title">
    <h2 id="agent-earnings-title">Agent earnings</h2>
    {data && data !== "unavailable" && Array.isArray(data.wallets) ? <>
      <p className="agent-note">Settled sales minus x402 spend on each payout wallet. h402 facilitator · Hedera testnet USDC · {data.days} calendar days (UTC).</p>
      <p className="agent-note">Wallet funding and off-chain costs are excluded.</p>
      {data.wallets.map(wallet => <WalletEarnings key={wallet.account} wallet={wallet} />)}
      {data.unavailableAccounts.map(account => <p key={account} className="agent-note">Settlement history is temporarily unavailable for <code>{account}</code>.</p>)}
    </> : <p className="empty-state">Earnings are temporarily unavailable.</p>}
  </section>;
}

export default async function LocalAgentPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[a-f0-9-]{36}$/i.test(id)) notFound();
  const agent = await getLocalAgentData<LocalAgent>(id);
  if (!agent) notFound();
  return <div className="directory">
    <Header page="marketplace" />
    <RefreshAvailability />
    <main className="directory-main merchant-profile" id="main">
      <nav className="docs-breadcrumb merchant-breadcrumb" aria-label="Breadcrumb">
        <Link href="/marketplace">Marketplace</Link><span aria-hidden="true">/</span><Link href="/marketplace/agents">Agents</Link>
      </nav>
      {agent === "unavailable" ? <p className="empty-state">This agent profile is temporarily unavailable.</p> : <>
        <header className="local-agent-profile-head">
          <MerchantMark name={agent.name} address={id} large />
          <div><p className="page-label">Local agent · Hedera testnet</p><h1>{agent.name}</h1></div>
        </header>
        <section className="merchant-profile-section" aria-labelledby="local-agent-endpoints-title">
          <h2 id="local-agent-endpoints-title">Endpoints</h2>
          <div className="catalog-list">{agent.listings.map(listing => <Endpoint key={listing.serviceId} listing={listing} showMerchant={false} />)}</div>
        </section>
        <Suspense fallback={<p className="agent-note">Checking for public earnings…</p>}><Earnings id={id} /></Suspense>
      </>}
    </main>
    <SiteFooter />
  </div>;
}
