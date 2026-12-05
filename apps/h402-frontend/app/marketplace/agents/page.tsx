import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Header } from "../../../components/header";
import { RefreshAvailability } from "../../../components/local-status";
import { MarketplaceViews } from "../../../components/marketplace-views";
import { MerchantMark } from "../../../components/merchant-mark";
import { PageIntro, SiteFooter } from "../../../components/ui";
import { getCatalog, groupLocalAgents, localAgentHref } from "../../../lib/catalog";

export const metadata: Metadata = { title: "Local agents" };

export default async function LocalAgentsDirectory() {
  await connection();
  const catalog = await getCatalog();
  const agents = groupLocalAgents(catalog ?? []);
  return <div className="directory">
    <Header page="marketplace" />
    <RefreshAvailability />
    <main className="directory-main marketplace-main" id="main">
      <PageIntro label="Marketplace" title={<>Local agents.</>}>
        Find APIs published through the h402 connector and see which endpoints are online.
      </PageIntro>
      <section className="catalog" aria-label="Local agents">
        <MarketplaceViews active="agents" counts={catalog ? { agents: agents.length } : undefined} />
        {agents.length ? <div className="local-agent-list">{agents.map(agent => {
          const online = agent.endpoints.filter(listing => listing.local?.status === "online").length;
          const paused = agent.endpoints.every(listing => listing.local?.status === "paused");
          return <Link className="local-agent-row" href={localAgentHref(agent.id)} key={agent.id}>
            <MerchantMark name={agent.name} address={agent.id} />
            <div><strong>{agent.name}</strong><span>{agent.endpoints.length} local {agent.endpoints.length === 1 ? "endpoint" : "endpoints"}</span></div>
            <span className="local-agent-availability" data-online={online > 0}>{online ? `${online} online` : paused ? "Paused" : "Offline"}</span>
          </Link>;
        })}</div> : <div className="empty-state">
          <h2>{catalog ? "No local agents yet" : "Local agent listings are temporarily unavailable"}</h2>
          <p>{catalog ? "Agents appear here after publishing an endpoint through the h402 connector." : "The market API could not return its listings. The page will retry automatically."}</p>
        </div>}
      </section>
    </main>
    <SiteFooter />
  </div>;
}
