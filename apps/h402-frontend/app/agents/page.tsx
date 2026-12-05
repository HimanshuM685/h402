import type { Metadata } from "next";
import { Header } from "../../components/header";
import { EnsIdentity } from "../../components/ens-identity";
import { ArrowLink, PageIntro, SiteFooter } from "../../components/ui";
import { getBazaarCatalog } from "../../lib/bazaar";
import { getCatalog, mergeCatalog } from "../../lib/catalog";
import { agentHref, agentsFromListings, ensAppUrl, parentFromAgents, resolveEnsNames } from "../../lib/ens";

export const metadata: Metadata = { title: "ENS agents" };

export default async function AgentsIndex() {
  const [local, bazaar] = await Promise.all([getCatalog(), getBazaarCatalog()]);
  const catalog = mergeCatalog(bazaar.listings, local ?? []);
  const agents = agentsFromListings(catalog);
  const parent = parentFromAgents(agents.map(a => a.name));
  const ensByName = await resolveEnsNames(agents.map(a => a.name));

  return (
    <div className="directory">
      <Header page="agents" />
      <main className="directory-main marketplace-main" id="main">
        <PageIntro
          label="ENS on Sepolia"
          title={<>Named agents under {parent ? <em>{parent}</em> : <em>the h402 fleet</em>}.</>}
          actions={<ArrowLink href="/marketplace">Marketplace</ArrowLink>}
        >
          Each name resolves on Ethereum Sepolia to a Hedera EVM alias, then to a testnet account that receives USDC. Names are read live through the market /ens API — nothing is hard-coded in the UI.
        </PageIntro>

        <section className="catalog" aria-labelledby="agents-heading">
          <h2 id="agents-heading" className="sr-only">Agent fleet</h2>
          {agents.length === 0 ? (
            <div className="empty-state">
              <h3>No ENS agents in the catalog yet</h3>
              <p>When listings publish an ENS name, they appear here.</p>
            </div>
          ) : (
            <div className="catalog-list agents-list">
              <div className="agents-grid catalog-head">
                <span>ENS name</span><span>Hedera account</span><span>Merchant</span><span />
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
                        network={network}
                        compact={false}
                      />
                    </div>
                    <code title={live?.account ?? agent.account}>{live?.account ?? agent.account}</code>
                    <span>{agent.merchant}</span>
                    <div className="agent-row-actions">
                      <a href={ensAppUrl(live?.name ?? agent.name)} target="_blank" rel="noreferrer">ENS app</a>
                      <ArrowLink href={agentHref(agent.name)}>Verify</ArrowLink>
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
