import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { Endpoint } from "../../../../components/endpoint";
import { Header } from "../../../../components/header";
import { RefreshAvailability } from "../../../../components/local-status";
import { MerchantMark } from "../../../../components/merchant-mark";
import { SiteFooter } from "../../../../components/ui";
import { WalletEarnings } from "../../../../components/agent-pnl";
import { EarningsSkeleton } from "../../../../components/loading-skeleton";
import { getLocalAgentData, type LocalAgent, type PublicEarnings } from "../../../../lib/local-agents";

export const metadata: Metadata = { title: "Local agent profile" };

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
        <Suspense fallback={<EarningsSkeleton />}><Earnings id={id} /></Suspense>
      </>}
    </main>
    <SiteFooter />
  </div>;
}
