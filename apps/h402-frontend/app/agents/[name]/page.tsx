import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Fragment, Suspense } from "react";
import { EarningsSkeleton } from "../../../components/loading-skeleton";
import { AgentEarnings } from "../../../components/agent-pnl";
import { Endpoint } from "../../../components/endpoint";
import { Header } from "../../../components/header";
import { SparkIcon } from "../../../components/icons";
import { CopyButton } from "../../../components/copy-button";
import { CodeExample } from "../../../components/code-example";
import { ArrowLink, SiteFooter } from "../../../components/ui";
import { isOurs } from "../../../lib/activity";
import { getCatalog } from "../../../lib/catalog";
import { getPublicEarnings } from "../../../lib/local-agents";
import { marketApiUrl } from "../../../lib/market";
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
  verified: boolean; incomplete?: boolean; warnings: string[];
};

async function getAgent(name: string): Promise<AgentView | null | "error"> {
  try {
    const url = new URL("/ens/agent", marketApiUrl);
    url.searchParams.set("name", name);
    const r = await fetch(url, { next: { revalidate: 30 }, signal: AbortSignal.timeout(12_000) });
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

/** Route paths from the agent-context JSON block (owner-written; h402 re-checks everything before paying). */
function routePaths(context: string | null) {
  try {
    const routes = JSON.parse(context?.match(/```json\s*([\s\S]*?)```/)?.[1] ?? "{}").routes;
    return Array.isArray(routes) ? routes.flatMap(r => { try { return [new URL(String(r.url)).pathname]; } catch { return []; } }) : [];
  } catch { return []; }
}

/** Why the name cannot be paid yet, in plain words, or null. */
function blocker(a: AgentView) {
  if (!a.checks.forward) return "The name has no address record yet.";
  if (!a.checks.mirror) return "No Hedera account carries the name's address.";
  if (!a.checks.consent) return "The Hedera account has no valid consent to this name. The merchant runs pnpm ens:consent to sign it (consent lasts 90 days).";
  if (a.records.status !== "active") return `The agent marked itself ${a.records.status ?? "inactive"}, so h402 will not pay it right now.`;
  return null;
}

/** Single-quoted for a POSIX shell. */
const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
const SAFE_PATH = /^\/[A-Za-z0-9._~\/-]{0,200}$/;

function UseThisName({ agent: a }: { agent: AgentView }) {
  // Path and price are owner-written: only plain values go into copyable snippets, and the shell one is quoted anyway.
  const paths = routePaths(a.records.context).filter(p => SAFE_PATH.test(p));
  const path = paths[0]; // unknown when the context lists no routes: a single-route name needs none
  const pathArg = paths.length > 1 ? `, "path": ${JSON.stringify(path)}` : "";
  const max = a.records.priceUsd && /^\d+(\.\d{1,6})?$/.test(a.records.priceUsd) ? a.records.priceUsd : "0.10";
  const why = blocker(a);
  return (
    <section className="merchant-profile-section" aria-labelledby="agent-use">
      <h2 id="agent-use">Use this name</h2>
      {why ? <p className="agent-note"><strong>Not payable yet.</strong> {why} Until then, agents refuse to pay this name.</p>
        : <p className="agent-note">Agents can pay this name directly. Before any USDC moves, h402 checks on chain that the name, the Hedera account and the account&apos;s own signature agree, and that the agent is active.{paths.length > 1 ? ` It sells ${paths.join(", ")}.` : ""}</p>}
      {!why && <>
        <CodeExample name="Ask your agent (h402 MCP)" code={`Pay ${a.name}${path ? ` ${path}` : ""} with {"query": "…"} for at most $${max}.`} wrap />
        <CodeExample name="call_service arguments" code={`{ "service": "${a.name}"${pathArg}, "input": { … }, "max_price": ${max} }`} wrap />
        {path && <CodeExample name="Command line" code={`HEDERA_ID=0.0.xxxx HEDERA_KEY=<ecdsa hex> pnpm buy ${shq(a.name)} ${shq(path)} '{…}' --max-usd ${max}`} wrap />}
      </>}
    </section>
  );
}

async function Earnings({ account }: { account: string }) {
  const data = await getPublicEarnings(account);
  return data === null ? null : <AgentEarnings data={data} />;
}

async function Listings({ account }: { account: string }) {
  const listings = (await getCatalog())?.filter(l => l.payTo === account);
  return <section className="merchant-profile-section" aria-labelledby="agent-listings">
    <h2 id="agent-listings">What it is doing</h2>
    {listings === undefined ? <p className="empty-state">The marketplace catalog is temporarily unavailable.</p>
      : listings.length ? <div className="catalog-list">{listings.map(l => <Endpoint key={l.serviceId} listing={l} showMerchant={false} />)}</div>
      : <p className="empty-state">No published endpoints in the marketplace right now.</p>}
  </section>;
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
            <h1 id="agent-title" className="agent-title">{a.name.split(".").map((part, i) => <Fragment key={i}>{i ? <>.<wbr /></> : null}{part}</Fragment>)}</h1>
            <div className="agent-badges">
              {isOurs(a.name, a.accountId) && <span className="agent-badge ok">Built by h402</span>}
              {a.verified
                ? <span className="agent-badge ok">Verified: name, Hedera account and signed consent agree</span>
                : a.incomplete
                  ? <span className="agent-badge">Unknown: some records could not be read right now. Reload in a minute.</span>
                  : <span className="agent-badge bad">Unverified: agents will not pay this name yet</span>}
            </div>
          </div>
          <div className="merchant-profile-links">
            <ArrowLink href={ensAppUrl(a.name, a.chainId)} external>Records in the ENS app</ArrowLink>
            {a.accountId && <ArrowLink href={hashscanAccountUrl(a.accountId)} external>Account on HashScan</ArrowLink>}
            {a.registry && <ArrowLink href={`${etherscan(a.chainId)}/nft/${a.registry.registry.split(":")[2]}/${a.registry.agentId}`} external>ERC-8004 agent #{a.registry.agentId}</ArrowLink>}
            {a.accountId && <ArrowLink href={`/marketplace?wallet=${encodeURIComponent(a.accountId)}&network=hedera:testnet`}>Endpoints in the marketplace</ArrowLink>}
          </div>
        </div>
      </div>
    </section>

    {a.accountId && <Suspense fallback={<EarningsSkeleton />}>
      <Earnings account={a.accountId} />
    </Suspense>}
    {a.accountId && <Suspense fallback={null}><Listings account={a.accountId} /></Suspense>}

    <UseThisName agent={a} />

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
