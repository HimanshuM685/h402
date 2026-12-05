import type { Metadata } from "next";
import { Header } from "../../components/header";
import { EnsIdentity } from "../../components/ens-identity";
import { ArrowLink, PageIntro, SiteFooter } from "../../components/ui";
import { getBazaarCatalog } from "../../lib/bazaar";
import { getCatalog, mergeCatalog } from "../../lib/catalog";
import { agentHref, agentsFromListings, parentFromAgents, resolveEnsNames } from "../../lib/ens";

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
          Every verified merchant gets a name. Agents can pay a name directly (<code>call_service</code> with <code>service: "name.eth"</code>), and h402 checks on chain that the name, its Hedera account and the account&apos;s signed consent agree before any USDC moves. Unverified names are shown but never paid.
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
                <span>ENS name</span><span>Hedera account</span><span>Merchant</span><span>Payable by name</span>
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
