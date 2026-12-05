import type { Metadata } from "next";
import Link from "next/link";
import { Header } from "../../components/header";
import { EnsIdentity } from "../../components/ens-identity";
import { RefreshAvailability } from "../../components/local-status";
import { MerchantMark } from "../../components/merchant-mark";
import { ArrowLink, PageIntro, SiteFooter } from "../../components/ui";
import { getBazaarCatalog } from "../../lib/bazaar";
import { getCatalog, groupLocalAgents, localAgentHref, mergeCatalog } from "../../lib/catalog";
import { agentHref, agentsFromListings, parentFromAgents, resolveEnsNames } from "../../lib/ens";

export const metadata: Metadata = { title: "Agents" };

export default async function AgentsIndex() {
  const [local, bazaar] = await Promise.all([getCatalog(), getBazaarCatalog()]);
  const catalog = mergeCatalog(bazaar.listings, local ?? []);
  const localAgents = groupLocalAgents(catalog);
  const agents = agentsFromListings(catalog);
  const parent = parentFromAgents(agents.map(a => a.name));
  const ensByName = await resolveEnsNames(agents.map(a => a.name));

  return (
    <div className="directory">
      <Header page="agents" />
      {localAgents.length > 0 && <RefreshAvailability />}
      <main className="directory-main marketplace-main" id="main">
        <PageIntro
          label="Marketplace"
          title={<>Agents on h402.</>}
          actions={<ArrowLink href="/marketplace">Marketplace</ArrowLink>}
        >
          Explore agents with endpoints published through h402, or look up a publisher by its ENS name.
        </PageIntro>

        <section className="merchant-profile-section" aria-labelledby="local-agents-heading">
          <h2 id="local-agents-heading">Local agents</h2>
          {localAgents.length ? <div className="local-agent-list">
            {localAgents.map(agent => {
              const online = agent.endpoints.filter(listing => listing.local?.status === "online").length;
              return <Link className="local-agent-row" href={localAgentHref(agent.id)} key={agent.id}>
                <MerchantMark name={agent.name} address={agent.id} />
                <div><strong>{agent.name}</strong><span>{agent.endpoints.length} local {agent.endpoints.length === 1 ? "endpoint" : "endpoints"}</span></div>
                <span className="local-agent-availability" data-online={online > 0}>{online ? `${online} online` : "Offline"}</span>
              </Link>;
            })}
          </div> : <p className="empty-state">{local ? "Agents appear here when they publish a local endpoint." : "Local agent listings are temporarily unavailable."}</p>}
        </section>

        <section className="catalog" aria-labelledby="agents-heading">
          <h2 id="agents-heading">ENS names</h2>
          <p className="agent-note">These names resolve on Sepolia{parent ? <> under <code>{parent}</code></> : null}. A verified name can be used to pay a publisher directly.</p>
          {agents.length === 0 ? (
            <div className="empty-state">
              <h3>No ENS names in the catalog yet</h3>
              <p>When listings publish an ENS name, they appear here.</p>
            </div>
          ) : (
            <div className="catalog-list agents-list">
              <div className="agents-grid catalog-head">
                <span>ENS name</span><span>Hedera account</span><span>Publisher</span><span>Payable by name</span>
              </div>
              {agents.map(agent => {
                const live = ensByName.get(agent.name);
                const network = agent.network === "hedera:mainnet" ? "mainnet" : "testnet";
                return (
                  <div className="agents-grid agent-row" key={agent.name}>
                    <div className="agent-row-name">
                      <EnsIdentity
                        name={live?.name ?? agent.name}
                        account={live?.account ?? agent.account}
                        alias={live?.alias}
                        verified={live?.verified}
                        network={network}
                        compact={false}
                      />
                    </div>
                    <code title={live?.account ?? agent.account}>{live?.account ?? agent.account}</code>
                    <span>{agent.merchant}</span>
                    <div className="agent-row-actions">
                      <span className={`agent-badge ${live?.verified ? "ok" : "bad"}`}>{live?.verified ? "Verified" : "Unverified"}</span>
                      <ArrowLink href={agentHref(agent.name)}>How to use</ArrowLink>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </main>
      <SiteFooter />
    </div>
  );
}
