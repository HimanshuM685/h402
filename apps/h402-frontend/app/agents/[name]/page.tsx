import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Header } from "../../../components/header";
import { SparkIcon } from "../../../components/icons";
import { CopyButton } from "../../../components/copy-button";
import { ArrowLink, SiteFooter } from "../../../components/ui";
import {
  aliasEtherscanUrl, ensAppUrl, ensEtherscanUrl, hashscanAccountUrl, shortId,
} from "../../../lib/ens";

export const dynamic = "force-dynamic"; // live chain data on every view (the market caches reads for a minute)

type Entry = { chainId: number; address: string | null };
type AgentView = {
  name: string; alias: string | null; accountId: string | null; chainId: number;
  records: { context: string | null; endpoints: { mcp: string | null; web: string | null; a2a: string | null }; status: string | null; priceUsd: string | null };
  paymentPreference: { raw: string | null; entries: Entry[] | null; usdcHederaTestnet: boolean };
  accounts: { address: string; chainId: number; consent: string; expiresAt?: number }[];
  registry: { registry: string; agentId: string; textRecord: boolean; uriNamesThisName: boolean } | null;
  checks: { forward: boolean; mirror: boolean; consent: boolean; registry: boolean; payment: boolean };
  verified: boolean; warnings: string[];
};

async function getAgent(name: string): Promise<AgentView | null | "error"> {
  try {
    const url = new URL("/ens/agent", process.env.MARKET_API_URL ?? "http://127.0.0.1:4000");
    url.searchParams.set("name", name);
    const r = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(20_000) });
    if (r.status === 400) return null;
    return r.ok ? await r.json() as AgentView : "error";
  } catch { return "error"; }
}

export async function generateMetadata({ params }: { params: Promise<{ name: string }> }): Promise<Metadata> {
  return { title: decodeURIComponent((await params).name) };
}

const date = (s?: number) => s ? new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" }).format(new Date(s * 1000)) : "";
const chainName = (id: number) => id === 1 ? "Ethereum" : id === 11155111 ? "Sepolia" : id === 296 ? "Hedera testnet (eip155:296)" : `eip155:${id}`;
const etherscan = (chainId: number) => chainId === 11155111 ? "https://sepolia.etherscan.io" : "https://etherscan.io";

export default async function AgentPage({ params }: { params: Promise<{ name: string }> }) {
  const name = decodeURIComponent((await params).name).toLowerCase();
  const agent = await getAgent(name);
  if (agent === null) notFound();

  return (
    <div className="directory">
      <Header page="agents" />
      <main className="directory-main merchant-profile" id="main">
        <nav className="docs-breadcrumb merchant-breadcrumb" aria-label="Breadcrumb">
          <Link href="/marketplace">Marketplace</Link><span aria-hidden="true">/</span>
          <Link href="/agents">Agents</Link><span aria-hidden="true">/</span>
          <span aria-current="page">{name}</span>
        </nav>
        {agent === "error" ? <p className="empty-state">Could not read {name} right now. Try again in a minute.</p> : <AgentBody agent={agent} />}
      </main>
      <SiteFooter />
    </div>
  );
}

function ResolutionChain({ agent: a }: { agent: AgentView }) {
  return (
    <ol className="resolution-chain" aria-label="Resolution chain">
      <li>
        <span className="resolution-step">1</span>
        <div>
          <strong>ENS name</strong>
          <p>
            <a href={ensAppUrl(a.name, a.chainId)} target="_blank" rel="noreferrer">{a.name}</a>
            {" · "}
            <a href={ensEtherscanUrl(a.name, a.chainId)} target="_blank" rel="noreferrer">history on Etherscan</a>
          </p>
          <small>Records live on {chainName(a.chainId)}</small>
        </div>
      </li>
      <li>
        <span className="resolution-step">2</span>
        <div>
          <strong>EVM alias (0x)</strong>
          {a.alias ? (
            <p>
              <a href={aliasEtherscanUrl(a.alias, a.chainId)} target="_blank" rel="noreferrer"><code>{a.alias}</code></a>
              <CopyButton value={a.alias} label="Copy alias" />
            </p>
          ) : <p className="muted">No address record</p>}
          <small>Same address on Sepolia and Hedera eip155:296</small>
        </div>
      </li>
      <li>
        <span className="resolution-step">3</span>
        <div>
          <strong>Hedera account</strong>
          {a.accountId ? (
            <p>
              <a href={hashscanAccountUrl(a.accountId)} target="_blank" rel="noreferrer"><code>{a.accountId}</code></a>
              <CopyButton value={a.accountId} label="Copy account" />
            </p>
          ) : <p className="muted">No mirror-node alias match</p>}
          <small>Where USDC payouts settle on Hedera testnet</small>
        </div>
      </li>
    </ol>
  );
}

function AgentBody({ agent: a }: { agent: AgentView }) {
  const proof = a.accounts.find(x => x.address === a.alias);
  const pref = a.paymentPreference.entries?.map(e => `${e.address ? (e.address === "0x0000000000000000000000000000000000068cda" ? "USDC 0.0.429274" : e.address) : "native"} on ${chainName(e.chainId)}`);
  const checks: [boolean, string, string][] = [
    [a.checks.forward, `Name resolves on ${chainName(a.chainId)}`, a.alias ? `to ${shortId(a.alias)}` : "no address record"],
    [a.checks.mirror, "Hedera mirror node maps the address to an account", a.accountId ?? "no account carries this EVM alias"],
    [a.checks.consent, "The account signed consent to be listed (ENSIP-28)", proof ? `${proof.consent}${proof.expiresAt ? `, until ${date(proof.expiresAt)}` : ""}` : "missing"],
    [a.checks.registry, "Linked to an onchain agent registry (ENSIP-25, ERC-8004)", a.registry ? `agent #${a.registry.agentId}${a.registry.textRecord ? "" : ", no agent-registration record"}${a.registry.uriNamesThisName ? "" : ", registration file does not name this ENS name"}` : "not registered"],
    [a.checks.payment, "Prefers USDC on Hedera testnet (ENSIP-31)", pref?.join("; ") ?? (a.paymentPreference.raw ? "malformed, ignored" : "no payment-preference")],
    [a.records.status === "active", "Status set by the agent (com.h402.status)", `${a.records.status ?? "unset"}${a.records.priceUsd ? ` · ${a.records.priceUsd} USD per call` : ""}`],
  ];
  return <>
    <section className="merchant-profile-hero" aria-labelledby="agent-title">
      <div className="merchant-profile-content">
        <div className="merchant-profile-heading">
          <div>
            <p className="page-label"><SparkIcon width="12" height="12" />ENS agent</p>
            <h1 id="agent-title">{a.name}</h1>
            <p className={`agent-badge ${a.verified ? "ok" : "bad"}`}>{a.verified ? "Verified: name, Hedera account and signed consent agree" : "Not verified"}</p>
          </div>
          <div className="merchant-profile-links">
            <ArrowLink href={ensAppUrl(a.name, a.chainId)} external>Records in the ENS app</ArrowLink>
            {a.accountId && <ArrowLink href={hashscanAccountUrl(a.accountId)} external>Account on HashScan</ArrowLink>}
            {a.registry && <ArrowLink href={`${etherscan(a.chainId)}/nft/${a.registry.registry.split(":")[2]}/${a.registry.agentId}`} external>ERC-8004 agent #{a.registry.agentId}</ArrowLink>}
            {a.accountId && <ArrowLink href={`/marketplace/merchants/testnet/${a.accountId}`}>Endpoints in the marketplace</ArrowLink>}
          </div>
        </div>
      </div>
    </section>

    <section className="merchant-profile-section" aria-labelledby="agent-chain">
      <h2 id="agent-chain">Resolution chain</h2>
      <p className="agent-note">ENS on Sepolia names the agent; the address record is the Hedera EVM alias; the mirror node maps that alias to the payout account.</p>
      <ResolutionChain agent={a} />
    </section>

    <section className="merchant-profile-section" aria-labelledby="agent-checks">
      <h2 id="agent-checks">Checks</h2>
      <ul className="agent-checks">
        {checks.map(([ok, label, detail]) => <li key={label} className={ok ? "ok" : "bad"}>
          <span aria-hidden="true">{ok ? "✓" : "✗"}</span><div><strong>{label}</strong><small>{detail}</small></div>
          <span className="sr-only">{ok ? "passed" : "failed"}</span>
        </li>)}
      </ul>
      {a.warnings.length > 0 && <p className="agent-warnings">{a.warnings.join(" · ")}</p>}
    </section>

    <section className="merchant-profile-section" aria-labelledby="agent-records">
      <h2 id="agent-records">Records</h2>
      <p className="agent-note">Read live from {chainName(a.chainId)}. Written by the name&apos;s owner, except status and price, which the agent&apos;s own key may edit through Enhanced Access Control.</p>
      <dl className="agent-records">
        <dt>agent-endpoint[mcp]</dt><dd>{a.records.endpoints.mcp ? <code>{a.records.endpoints.mcp}</code> : "unset"}</dd>
        <dt>agent-endpoint[web]</dt><dd>{a.records.endpoints.web ? <code>{a.records.endpoints.web}</code> : "unset"}</dd>
        <dt>payment-preference</dt><dd><code>{a.paymentPreference.raw ?? "unset"}</code></dd>
        <dt>accounts[296]</dt><dd>{a.accounts.length ? a.accounts.map(x => <div key={x.address}><code>{x.address}</code> {x.consent}{x.expiresAt ? ` until ${date(x.expiresAt)}` : ""}</div>) : "none"}</dd>
        <dt>agent-context</dt><dd><pre className="agent-context">{a.records.context ?? "unset"}</pre></dd>
      </dl>
    </section>
  </>;
}
