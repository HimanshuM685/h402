const escape = (s: string) => s.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

function page(title: string, body: string, content: string) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title} | h4o2</title><link rel="stylesheet" href="/agent/assets/agent.css">
<script src="/agent/assets/agent.js" type="module"></script></head>
<body ${body}><main><header><span>h4o2</span><span>Hedera testnet</span></header>${content}</main></body></html>`;
}

export function renderWalletLogin(projectId: string, id: string, callback?: string) {
  const host = callback ? escape(new URL(callback).host) : null;
  return page("Connect wallet", `data-login="${escape(id)}" data-project="${escape(projectId)}"`, `
<h1>${host ? "Connect your agent" : "Open agent settings"}</h1>
<p>${host ? `This connection returns to <strong>${host}</strong>. It can read your agent’s activity and pay approved endpoints within your budget.` : "Prove control of the wallet you used to connect your agent."}</p>
<p>Use a Hedera testnet account in HashPack or another compatible wallet. You’ll approve a sign-in message.</p>
<button id="connect">Connect wallet</button>
<section id="pairing" hidden>
  <h2>Pair with your wallet</h2>
  <p>Scan the QR code in HashPack mobile, or copy the pairing link into your wallet’s WalletConnect menu.</p>
  <img id="pairing-qr" alt="WalletConnect pairing QR code" width="240" height="240">
  <button id="copy-link" type="button">Copy pairing link</button>
</section>
<label id="account-label" hidden>Hedera testnet account <select id="wallet-account"></select>
  <button id="confirm-account" type="button">Sign in with this account</button>
</label>
<a id="return-client" hidden>Return to MCP client</a>
<p id="status" role="status"></p>`);
}

export function renderDashboard() {
  return page("Agent settings", "data-dashboard", `
<h1>Agent settings</h1>
<p id="status" role="status">Loading your agent…</p>
<section aria-labelledby="wallet-title"><h2 id="wallet-title">Spending wallet</h2>
  <dl id="wallet"></dl><p id="fund"></p><button id="provision" hidden>Create testnet spending wallet</button>
</section>
<section aria-labelledby="budget-title"><h2 id="budget-title">Spending controls</h2>
  <p>The cap is the agent’s total USDC budget. Approvals apply to the listed endpoint and its current version.</p>
  <form id="budget"><label>Total cap (testnet USDC) <input name="limit" type="number" min="0" max="1000" step="0.000001" required></label>
    <button>Save budget</button></form>
  <form id="service-search"><label>Find an endpoint <input name="query" type="search" maxlength="200"></label><button>Search</button></form>
  <ul id="services"></ul>
  <h3>Approved endpoints</h3><ul id="approved"></ul>
</section>
<section aria-labelledby="activity-title"><h2 id="activity-title">Recent receipts</h2><ul id="receipts"></ul></section>
<section aria-labelledby="client-title"><h2 id="client-title">Connected clients</h2><ul id="clients"></ul>
  <button id="sign-out">Sign out of settings</button>
</section>`);
}
