import type { Metadata } from "next";
import { connection } from "next/server";
import { Header } from "../../components/header";
import { EnsIdentity } from "../../components/ens-identity";
import { ArrowLink, PageIntro, SiteFooter } from "../../components/ui";
import { isOurs } from "../../lib/activity";
import { getBazaarCatalog } from "../../lib/bazaar";
import { getCatalog, mergeCatalog } from "../../lib/catalog";
import { agentHref, agentsFromListings, parentFromAgents, resolveEnsNames } from "../../lib/ens";

export const metadata: Metadata = { title: "ENS agents" };

export default async function AgentsIndex() {
  await connection();
  const [local, bazaar] = await Promise.all([getCatalog(), getBazaarCatalog()]);
  const catalog = mergeCatalog(bazaar.listings, local ?? []);
  const agents = agentsFromListings(catalog.filter(listing => !listing.local));
  const parent = parentFromAgents(agents.map(a => a.name));
  const ensByName = await resolveEnsNames(agents.map(a => a.name));

  return (
    <div className="directory">
      <Header page="agents" />
      <main className="directory-main marketplace-main" id="main">
        <PageIntro
          label="ENS on Sepolia"
          title={<>ENS agents.</>}
          actions={<ArrowLink href="/marketplace">Marketplace</ArrowLink>}
        >
          Find publishers by their ENS name and check whether you can pay them by name with h402.
        </PageIntro>
        <section className="catalog" aria-labelledby="agents-heading">
          <h2 className="sr-only" id="agents-heading">ENS names</h2>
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
                      {isOurs(agent.name, live?.account ?? agent.account) && <span className="agent-badge ok">Built by h402</span>}
                      {live?.verified === false
                        ? <span className="agent-badge bad">Unverified</span>
                        : live?.verified
                          ? <span className="agent-badge ok">Verified</span>
                          : <span className="agent-badge" title="The chain could not be read right now. Try again in a minute.">Unknown</span>}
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
