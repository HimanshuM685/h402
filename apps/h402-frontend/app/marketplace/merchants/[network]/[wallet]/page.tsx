import { MerchantStatus, RefreshAvailability } from "../../../../../components/local-status";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ArrowLink, SiteFooter } from "../../../../../components/ui";
import { SparkIcon } from "../../../../../components/icons";
import { CopyButton } from "../../../../../components/copy-button";
import { Endpoint } from "../../../../../components/endpoint";
import { EnsIdentity } from "../../../../../components/ens-identity";
import { Header } from "../../../../../components/header";
import { MerchantMark } from "../../../../../components/merchant-mark";
import { bazaarUrl, getBazaarMerchant } from "../../../../../lib/bazaar";
import { catalogHref, getCatalog, localAgentHref, mergeCatalog, networkLabel, offerLabel, walletExplorer } from "../../../../../lib/catalog";
import { agentHref, looksLikeEnsName, resolveEnsName, reverseEnsAccount } from "../../../../../lib/ens";

export const metadata: Metadata = { title: "Merchant profile" };

const dates = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" });
function displayDate(value?: string | null) {
  if (typeof value !== "string") return;
  const date = new Date(value);
  if (Number.isFinite(date.getTime())) return dates.format(date);
}

export default async function MerchantPage({ params }: { params: Promise<{ network: string; wallet: string }> }) {
  const { network, wallet: raw } = await params;
  if (network !== "testnet" && network !== "mainnet") notFound();
  const decoded = decodeURIComponent(raw);

  // Accept an ENS name in the wallet slot and send the judge to the Hedera account page.
  if (looksLikeEnsName(decoded)) {
    const resolved = await resolveEnsName(decoded);
    if (resolved?.account) redirect(`/marketplace/merchants/${network}/${resolved.account}`);
    redirect(agentHref(decoded.toLowerCase()));
  }
  if (!/^0\.0\.\d{1,19}$/.test(decoded)) notFound();
  const wallet = decoded;

  const networkId = `hedera:${network}`;
  const [bazaar, local, ensName] = await Promise.all([
    getBazaarMerchant(network, wallet),
    getCatalog(),
    reverseEnsAccount(wallet),
  ]);
  const matching = mergeCatalog(bazaar?.listings ?? [], local ?? []).filter(listing => listing.payTo === wallet && listing.network === networkId);
  const endpoints = matching.filter(listing => !listing.local?.agentId);
  const localAgents = new Set(matching.flatMap(listing => listing.local?.agentId ? [listing.local.agentId] : []));
  if (!endpoints.length && localAgents.size === 1) redirect(localAgentHref([...localAgents][0]));
  if (!endpoints.length && localAgents.size > 1) redirect("/marketplace/agents");
  // Market and Bazaar both unreachable: an outage, not a missing merchant. error.tsx offers a retry.
  if (!bazaar && local === null) throw new Error("catalog unavailable");
  if (!bazaar && endpoints.length === 0) notFound();

  const ens = ensName ?? endpoints.find(l => l.ensName)?.ensName ?? null;
  const lookup = ens ? await resolveEnsName(ens) : null;
  const name = bazaar?.name || endpoints[0]?.merchant || wallet;
  const website = bazaar?.website;
  const explorer = walletExplorer(networkId, wallet);
  const lastVerified = displayDate(bazaar?.lastVerifiedAt);
  const lastPaid = displayDate(bazaar?.lastPaidAt);
  const stats = [
    { label: "Published endpoints", value: endpoints.length.toLocaleString("en-US") },
    { label: "Settled payments", value: localAgents.size ? undefined : bazaar?.payments?.toLocaleString("en-US") },
    { label: "Unique payers", value: localAgents.size ? undefined : bazaar?.uniquePayers?.toLocaleString("en-US") },
    { label: "Payment volume", value: !localAgents.size && bazaar?.turnover.length ? bazaar.turnover.map(offerLabel).join(" · ") : undefined },
  ].filter(stat => stat.value !== undefined);

  return (
    <div className="directory">
      <Header page="marketplace" />
      {endpoints.some(l => l.local) && <RefreshAvailability />}
      <main className="directory-main merchant-profile" id="main">
        <nav className="docs-breadcrumb merchant-breadcrumb" aria-label="Breadcrumb">
          <Link href="/marketplace">Marketplace</Link><span aria-hidden="true">/</span>
          <Link href={catalogHref({ view: "merchants" })}>Merchants</Link><span aria-hidden="true">/</span>
          <span aria-current="page">{name}</span>
        </nav>

        <section className="merchant-profile-hero" aria-labelledby="merchant-title">
          <div className="merchant-cover" aria-hidden="true">
            {bazaar?.banner && <img src={bazaar.banner} alt="" referrerPolicy="no-referrer" />}
          </div>
          <div className="merchant-profile-content">
            <MerchantMark name={name} address={wallet} image={bazaar?.icon} large />
            <div className="merchant-profile-heading">
              <div>
                <p className="page-label"><SparkIcon width="12" height="12" />{networkLabel(networkId)} merchant</p>
                <h1 id="merchant-title">{name}</h1>
                <MerchantStatus states={endpoints.flatMap(l => l.local ? [l.local.status] : [])} total={endpoints.length} />
                {bazaar?.description && <p className="directory-description">{bazaar.description}</p>}
                <div className="merchant-wallet">
                  <span>Payout</span>
                  <EnsIdentity
                    name={lookup?.name ?? ens}
                    account={wallet}
                    alias={lookup?.alias}
                    verified={lookup?.verified}
                    network={network}
                    compact={false}
                  />
                  <CopyButton value={wallet} label="Copy payout wallet" />
                </div>
              </div>
              <div className="merchant-profile-links">
                {website && <ArrowLink href={website} external>Merchant website</ArrowLink>}
                {explorer && <ArrowLink href={explorer} external>Wallet on HashScan</ArrowLink>}
                {(lookup?.name ?? ens) && <ArrowLink href={agentHref(lookup?.name ?? ens!)}>ENS agent page</ArrowLink>}
              </div>
            </div>
            <dl className="merchant-profile-stats" aria-label="Merchant activity">
              {stats.map(({ label, value }) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
            </dl>
            {(lastVerified || lastPaid) && <p className="merchant-profile-dates">
              {lastVerified && <span>Last verified <time dateTime={bazaar?.lastVerifiedAt ?? undefined}>{lastVerified}</time></span>}
              {lastPaid && <span>Last payment <time dateTime={bazaar?.lastPaidAt ?? undefined}>{lastPaid}</time></span>}
              <a href={bazaarUrl}>Facilitator Bazaar</a>
            </p>}
          </div>
        </section>

        <section className="merchant-profile-section" id="endpoints" aria-labelledby="merchant-endpoints">
          <h2 id="merchant-endpoints">Endpoints</h2>
          {endpoints.length ? <div className="catalog-list">
            <div className="catalog-grid catalog-head merchant-endpoint-grid"><span>Endpoint</span><span>Route</span><span>Price per call</span><span /></div>
            {endpoints.map(listing => (
              <Endpoint
                key={listing.serviceId}
                listing={listing}
                showMerchant={false}
                ensAlias={lookup?.alias}
                ensVerified={lookup?.verified}
              />
            ))}
          </div> : <p className="empty-state">This merchant has no published endpoints available right now.</p>}
        </section>

        {bazaar && !localAgents.size && bazaar.recent.length > 0 && <section className="merchant-profile-section" aria-labelledby="merchant-payments">
          <h2 id="merchant-payments">Recent payments</h2>
          <ul className="catalog-list merchant-receipts">
            {bazaar.recent.map((entry, index) => (
              <li key={`${entry.reference}/${index}`}>
                <div><strong>{offerLabel(entry.payment)}</strong>{entry.route && <code>{entry.route}</code>}</div>
                <div>{displayDate(entry.date) && <time dateTime={entry.date}>{displayDate(entry.date)}</time>}
                  <a href={entry.explorer} rel="noreferrer">View on HashScan</a>
                </div>
              </li>
            ))}
          </ul>
        </section>}
      </main>
      <SiteFooter />
    </div>
  );
}
