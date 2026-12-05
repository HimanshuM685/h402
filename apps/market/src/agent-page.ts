import { SITE_URL, USDC } from "../../../packages/shared/src/pins.ts";
import { logoPath } from "./brand.ts";
import { merchantText } from "./net.ts";

const escape = (value: string) => value.replace(/[&<>"']/g, char => `&#${char.charCodeAt(0)};`);
const site = new URL(SITE_URL);
const docs = escape(new URL("/docs/mcp", site).href);
const marketplace = escape(new URL("/marketplace", site).href);

function page(title: string, body: string, content: string) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="theme-color" content="#000000"><title>${title} | h402</title>
<link rel="icon" type="image/png" href="${logoPath}">
<link rel="stylesheet" href="/agent/assets/agent.css"><script src="/agent/assets/agent.js" type="module"></script></head>
<body ${body}>
<a class="skip-link" href="#main">Skip to content</a>
<header class="site-header"><div class="site-nav">
  <a class="brand" href="${escape(site.href)}" aria-label="h402 home"><img src="${logoPath}" width="24" height="24" alt=""><span>h402</span></a>
  <nav aria-label="Site"><a href="${marketplace}">Marketplace</a><a href="${docs}">MCP guide</a></nav>
</div><span class="network">Hedera testnet</span></header>
<main id="main">${content}</main>
<footer class="site-footer"><span>h402</span><span>Paid APIs on Hedera. Buyers pay merchants directly in USDC through x402.</span></footer>
</body></html>`;
}

export function renderWalletLogin(projectId: string, id: string, callback?: string, clientName?: string) {
  const host = callback ? escape(new URL(callback).host) : null;
  const client = clientName ? escape(merchantText(clientName, 80)) || null : null; // also strips bidi overrides
  return page("Connect wallet", `data-login="${escape(id)}" data-project="${escape(projectId)}"`, `
<div class="connect-layout">
  <div class="connect-intro">
    <h1>${host ? "Connect your agent" : "Open agent settings"}</h1>
    <p class="lede">${host ? "Link a testnet wallet to use your h402 agent from this MCP client." : "Use the same testnet wallet you connected to h402 to manage its budget and approved endpoints."}</p>
    ${host ? "" : `<p>This page is for owners of an h402 agent: the wallet your AI client pays from, its budget and the endpoints it may pay. Just looking? <a href="${marketplace}">Browse the marketplace</a> or read the <a href="${docs}">MCP guide</a>; no sign-in needed.</p>`}
    ${host ? `<p class="client-return"><span>Connecting ${client ? `<strong>${client}</strong> (self-reported name), which returns to` : "to"}</span><strong>${host}</strong></p>` : ""}
    <ol class="connect-steps" aria-label="Sign-in steps">
      <li id="step-pair" aria-current="step"><span>1</span><div><strong>Pair your wallet</strong><p>Open HashPack and connect over WalletConnect.</p></div></li>
      <li id="step-sign"><span>2</span><div><strong>Sign a message</strong><p>Select your Hedera testnet account and confirm the sign-in.</p></div></li>
    </ol>
  </div>
  <section class="panel connection" aria-label="Wallet connection">
    <img class="connect-logo" src="${logoPath}" width="48" height="48" alt="">
    <div id="connect-start">
      <h2>Sign in with your wallet</h2>
      <p>Pair HashPack or another WalletConnect wallet to prove you control the account.</p>
      <button class="primary" id="connect" type="button">Connect wallet</button>
    </div>
    <div id="pairing" hidden>
      <h2>Scan to pair</h2><p>Scan the QR code in HashPack mobile, or paste the pairing link into your wallet.</p>
      <img id="pairing-qr" alt="WalletConnect pairing QR code" width="224" height="224">
      <button id="copy-link" type="button">Copy pairing link</button>
    </div>
    <div id="account-label" hidden>
      <h2>Choose your account</h2><p>Use the same account to reopen your agent in another client.</p>
      <label for="wallet-account">Hedera testnet account</label><select id="wallet-account"></select>
      <button class="primary" id="confirm-account" type="button">Sign in with this account</button>
    </div>
    <a class="button primary" id="return-client" href="#" hidden>Return to MCP client</a>
    <p class="feedback" id="status" role="status" aria-atomic="true"></p>
    <p class="connection-note">Signing in moves no funds. Your private key stays in your wallet.</p>
  </section>
</div>`);
}

export function renderDashboard(projectId: string) {
  return page("Agent settings", `data-dashboard data-project="${escape(projectId)}"`, `
<div class="dashboard-intro">
  <div><h1>Agent settings</h1><p class="lede">Manage what your agent can spend and which endpoints it can pay.</p></div>
  <button id="sign-out" type="button">Sign out</button>
</div>
<p class="feedback" id="status" role="status" aria-atomic="true">Loading your agent…</p>
<div class="overview">
  <section class="panel wallet-panel" aria-labelledby="wallet-title">
    <div class="section-heading"><h2 id="wallet-title">Spending wallet</h2><span class="wallet-symbol" aria-hidden="true"></span></div>
    <p class="metric" id="balance">—</p><p class="metric-label">Testnet USDC balance</p>
    <dl class="wallet-details" id="wallet"></dl>
    <div class="actions" id="wallet-actions" hidden>
      <button class="primary" id="open-funding" type="button">Fund from HashPack</button>
      <button id="copy-account" type="button">Copy address</button><a id="wallet-explorer" href="#">Open in HashScan</a>
    </div>
    <p class="funding" id="wallet-funding" hidden>Send testnet USDC (<code>${USDC}</code>) to this account or <a href="https://faucet.circle.com/">use the Circle faucet</a>.</p>
    <div class="wallet-identity" id="wallet-identity" hidden>
      <h3>HCS-14 agent identity</h3>
      <code id="identity-uaid"></code>
      <p class="funding" id="identity-status"></p>
      <div class="actions">
        <button id="identity-copy" type="button">Copy UAID</button>
        <button id="identity-publish" type="button" hidden>Publish on Hedera</button>
        <button id="identity-check" type="button" hidden>Check status</button>
        <a id="identity-public" href="#" hidden>View public record</a>
      </div>
    </div>
    <button class="primary" id="provision" type="button" hidden>Create spending wallet</button>
  </section>
  <section class="panel budget-panel" aria-labelledby="budget-title">
    <div class="section-heading"><h2 id="budget-title">Spending budget</h2></div>
    <p class="metric" id="remaining">—</p><p class="metric-label">Testnet USDC remaining</p>
    <meter id="budget-usage" min="0" max="1" value="0" aria-label="Used or reserved budget"></meter>
    <dl class="budget-details">
      <div><dt>Spent</dt><dd id="spent">—</dd></div><div><dt>Reserved</dt><dd id="reserved">—</dd></div><div><dt>Total cap</dt><dd id="total-cap">—</dd></div>
    </dl>
    <form id="budget" class="controls">
      <label>Total cap in testnet USDC<input name="limit" type="number" min="0" max="1000" step="0.000001" inputmode="decimal" required disabled></label>
      <button class="primary" type="submit" disabled>Save budget</button>
      <button id="quickstart" type="button" disabled>Quick start: $0.10 cap and h402 endpoints approved</button>
    </form>
  </section>
</div>
<section class="panel funding-panel" id="fund-wallet" aria-labelledby="fund-heading" hidden>
  <div class="section-heading"><h2 id="fund-heading">Fund your agent</h2><button id="close-funding" type="button">Close</button></div>
  <p>Send testnet HBAR or a fungible Hedera token from the wallet you signed in with. HashPack will ask you to approve the transfer and its network fee.</p>
  <form id="fund-form" class="controls">
    <label>Amount<input name="amount" type="text" inputmode="decimal" placeholder="1" autocomplete="off" maxlength="275" required></label>
    <label>Asset or token ID<input name="token" type="text" value="USDC" placeholder="USDC, HBAR, or token ID" maxlength="28" required></label>
    <button class="primary" type="submit">Review transfer</button>
  </form>
  <div id="fund-review" hidden>
    <dl class="fund-review" id="fund-details"></dl>
    <p>A new token may need an association. HashPack will show a separate approval and fee if it’s needed.</p>
    <div class="actions">
      <button class="primary" id="fund-approve" type="button">Approve in HashPack</button>
      <button id="fund-check" type="button">Check status</button>
      <a id="fund-explorer" href="#" hidden>View in HashScan</a>
    </div>
  </div>
  <div id="fund-pairing" hidden>
    <p>Scan in HashPack mobile or paste the pairing link into your wallet.</p>
    <img id="fund-qr" alt="WalletConnect QR code for wallet funding" width="224" height="224">
    <button id="fund-copy" type="button">Copy pairing link</button>
  </div>
</section>
<section class="dashboard-section earnings" id="earnings" aria-labelledby="earnings-title">
  <div class="section-heading">
    <div><h2 id="earnings-title">Agent earnings</h2><p class="earnings-period" id="earnings-period" hidden></p></div>
    <button type="button" id="earnings-refresh" disabled>Refresh earnings</button>
  </div>
  <p class="earnings-status" id="earnings-status" role="status">Loading earnings…</p>
  <div id="earnings-content" hidden>
    <div class="earnings-summary">
      <div class="earnings-margin">
        <p class="metric-label">x402 P&amp;L</p>
        <p class="metric" id="earnings-pnl">—</p>
        <p class="earnings-call-counts" id="earnings-call-counts"></p>
        <p class="earnings-note" id="earnings-note"></p>
      </div>
      <dl class="earnings-figures" id="earnings-figures"></dl>
    </div>
    <h3 class="earnings-receipts-title">Recent money movements</h3>
    <ul class="records earnings-records" id="earnings-rows"></ul>
  </div>
</section>
<section class="dashboard-section" id="endpoints" aria-labelledby="endpoints-title">
  <div class="section-heading"><h2 id="endpoints-title">Endpoint allowlist</h2><span id="approval-count" class="muted"></span></div>
  <p>Approve individual API routes. If a listing changes, review its new terms before approving it again.</p>
  <ul class="records" id="approved" aria-label="Approved endpoints"></ul>
  <div class="endpoint-search">
    <h3>Find an endpoint</h3>
    <form id="service-search" class="controls"><label class="search-label"><span class="sr-only">Search marketplace endpoints</span>
      <input name="query" type="search" placeholder="Endpoint, merchant, or payout address" maxlength="200" disabled></label><button type="submit" disabled>Search</button></form>
    <ul class="records" id="services" aria-label="Marketplace search results"></ul>
  </div>
</section>
<section class="dashboard-section" aria-labelledby="shares-title">
  <div class="section-heading"><h2 id="shares-title">Local endpoints</h2><button type="button" id="shares-refresh">Refresh</button></div>
  <p>Pair only a device you own. Approval opens one route for 24 hours and allows a paid verification call using the public example below. Buyers control the input. Only share APIs that are safe to run with untrusted data.</p>
  <ul class="records share-records" id="local-shares"></ul>
</section>
<div class="activity-grid">
  <section class="dashboard-section" aria-labelledby="activity-title"><h2 id="activity-title">Recent receipts</h2><ul class="records" id="receipts"></ul></section>
  <section class="dashboard-section" aria-labelledby="client-title"><h2 id="client-title">Connected clients</h2><ul class="records" id="clients"></ul></section>
</div>`);
}
