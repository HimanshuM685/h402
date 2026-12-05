import { SignClient } from "@walletconnect/sign-client";
import QRCode from "qrcode";
import { logoPath } from "../src/brand.ts";
import type { agentEarnings } from "../src/earnings.ts";
import type { localPublisherSettings } from "../src/local-agents.ts";
import type { identityStatus } from "../src/identity.ts";

const chain = "hedera:testnet";
const method = "hedera_signMessage";
const transferMethod = "hedera_signAndExecuteTransaction";
const requestIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const select = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const statusLine = select("status");
let walletClient: ReturnType<typeof SignClient.init> | undefined;

function connectWalletClient() {
  return walletClient ??= withTimeout(SignClient.init({
    projectId: document.body.dataset.project!,
    metadata: { name: "h402", description: "Connect your Hedera testnet account to h402.", url: location.origin,
      icons: [new URL(logoPath, location.origin).href] },
  }), 15_000, "Couldn't reach WalletConnect. Check your connection and try again.")
    .catch(error => {
      walletClient = undefined;
      console.warn(`WalletConnect init failed. Operator: check WALLETCONNECT_PROJECT_ID and that ${location.host} is in the Reown project's allowed domains.`, error);
      throw error;
    });
}

let feedbackTimer: ReturnType<typeof setTimeout> | undefined;
function feedback(message = "", kind: "info" | "error" | "success" = "info") {
  statusLine.dataset.kind = kind;
  statusLine.textContent = message;
  clearTimeout(feedbackTimer); // the dashboard banner is sticky: success notes clear themselves
  if (kind === "success") feedbackTimer = setTimeout(() => { if (statusLine.textContent === message) feedback(); }, 4_000);
}

async function request<T>(url: string, body?: object): Promise<T> {
  const response = await fetch(url, body === undefined ? undefined : {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => null);
  // Signed out (the owner session lasts 30 minutes): reload, and the login keeps ?fund= and #local-… on the way back.
  if (response.status === 401 && document.body.dataset.dashboard !== undefined) { location.reload(); return new Promise<never>(() => {}); }
  if (response.ok && data !== null) return data;
  if (typeof data?.error === "string" && /expired\. Start again\.$/.test(data.error)) { location.reload(); return new Promise<never>(() => {}); }
  throw new Error(data?.error ?? (response.status === 429 ? "Too many requests. Wait a moment and try again."
    : response.status >= 500 ? "h402 had a problem. Try again in a moment." : "The request failed. Try again."));
}

async function run(action: () => Promise<void>, button?: HTMLButtonElement) {
  if (button) button.disabled = true;
  feedback();
  try { await action(); }
  catch (error) { feedback(error instanceof Error ? error.message : "Something went wrong. Try again.", "error"); }
  finally { if (button) button.disabled = false; }
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([promise, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); })])
    .finally(() => clearTimeout(timer));
}

// HashPack (and other Hedera) browser extensions answer this postMessage handshake; same protocol as
// @hashgraph/hedera-wallet-connect shared/extensionController.js. Lets the extension pop up instead of only a QR code.
let extensionId: string | undefined;
window.addEventListener("message", event => {
  if (event.data?.type === "hedera-extension-response" && typeof event.data.metadata?.id === "string") extensionId ??= event.data.metadata.id;
});
const queryExtensions = () => window.postMessage({ type: "hedera-extension-query" }, location.origin);
setTimeout(queryExtensions, 200); // extension content scripts can load after this module
const openExtension = () => { if (extensionId) window.postMessage({ type: `hedera-extension-open-${extensionId}` }, location.origin); };
const connectExtension = (uri: string) => {
  if (extensionId) window.postMessage({ type: `hedera-extension-connect-${extensionId}`, pairingString: uri }, location.origin);
};

const FIVE_MINUTES = 5 * 60_000;
const TIMED_OUT = "Timed out waiting for the wallet. Check your wallet before you try again.";
const startPairing = (client: Awaited<ReturnType<typeof SignClient.init>>, walletMethod: string) =>
  withTimeout(client.connect({ requiredNamespaces: {
    hedera: { chains: [chain], methods: [walletMethod], events: [] },
  } }), 15_000, "WalletConnect didn't return a pairing link. Try again.");

async function copy(value: string, message: string) {
  try { await navigator.clipboard.writeText(value); }
  catch { throw new Error("Copy failed. Select the text instead."); }
  feedback(message, "success");
}

function codeRow(label: string, value: string, copyable = true) {
  const row = document.createElement("div");
  row.className = "code-row";
  const name = document.createElement("span");
  name.textContent = label;
  const code = document.createElement("code");
  code.textContent = value;
  row.append(name, code);
  if (copyable) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "copy-inline";
    button.dataset.copy = value;
    button.setAttribute("aria-label", `Copy ${label}`);
    button.textContent = "Copy";
    row.append(button);
  }
  return row;
}

document.addEventListener("click", event => {
  const button = (event.target as HTMLElement | null)?.closest<HTMLButtonElement>("button[data-copy]");
  if (!button?.dataset.copy) return;
  void run(() => copy(button.dataset.copy!, "Copied."), button);
});

async function login() {
  const { login: id } = document.body.dataset;
  feedback("Opening WalletConnect…");
  queryExtensions();
  const client = await connectWalletClient();
  const { uri, approval } = await startPairing(client, method);
  if (uri) {
    select<HTMLImageElement>("pairing-qr").src = await QRCode.toDataURL(uri, { width: 448, margin: 2 });
    select("connect-start").hidden = true;
    select("pairing").hidden = false;
    const copyButton = select<HTMLButtonElement>("copy-link");
    copyButton.onclick = () => void run(() => copy(uri, "Pairing link copied."));
    copyButton.focus();
    select<HTMLButtonElement>("cancel-pairing").onclick = () => location.reload(); // a fresh login id and pairing
    connectExtension(uri);
    feedback(extensionId ? "Approve pairing in your wallet extension, or scan the QR code." : "Approve pairing in your wallet.");
  }
  const session = await withTimeout(approval(), FIVE_MINUTES, TIMED_OUT);
  select("pairing").hidden = true;
  const walletAccounts = session.namespaces.hedera?.accounts ?? session.namespaces[chain]?.accounts ?? [];
  const accounts = [...new Set(walletAccounts.filter(a => /^hedera:testnet:0\.0\.[1-9]\d{0,18}$/.test(a)))];
  if (!accounts.length) throw new Error("Pair a Hedera testnet account in your wallet.");
  const accountSelect = select<HTMLSelectElement>("wallet-account");
  accountSelect.replaceChildren(...accounts.map(a => new Option(a.slice(chain.length + 1), a)));
  select("account-label").hidden = false;
  select("connect-start").hidden = true;
  select("step-pair").removeAttribute("aria-current");
  select("step-sign").setAttribute("aria-current", "step");
  accountSelect.focus();
  feedback();
  const confirm = select<HTMLButtonElement>("confirm-account");
  confirm.onclick = () => void run(async () => {
    const signerAccountId = accountSelect.value;
    const body = { id, account: signerAccountId.slice(chain.length + 1) };
    const { message } = await request<{ message: string }>("/agent/login/challenge", body);
    feedback("Approve the sign-in message in your wallet.");
    openExtension();
    const { signatureMap } = await withTimeout(client.request<{ signatureMap: string }>({
      topic: session.topic, chainId: chain, request: { method, params: { signerAccountId, message } },
    }), FIVE_MINUTES, TIMED_OUT);
    const { redirectTo } = await request<{ redirectTo: string }>("/agent/login/complete", { ...body, signatureMap });
    void client.disconnect({ topic: session.topic, reason: { code: 6000, message: "Sign-in complete" } }).catch(() => {});
    const target = new URL(redirectTo, location.origin);
    const fundingId = new URL(location.href).searchParams.get("fund");
    if (target.origin === location.origin && location.pathname === "/agent" && target.pathname === "/agent" &&
        fundingId && requestIdPattern.test(fundingId)) {
      target.searchParams.set("fund", fundingId);
      target.hash = "fund-wallet";
    }
    if (target.protocol === "cursor:") {
      const link = select<HTMLAnchorElement>("return-client");
      link.href = target.href;
      link.hidden = false;
      select("account-label").hidden = true;
      feedback("Wallet confirmed.", "success");
      link.focus();
      return;
    }
    if (location.pathname === "/agent" && target.origin === location.origin && target.pathname === "/agent" &&
        location.hash.startsWith("#local-") && requestIdPattern.test(location.hash.slice(7))) target.hash = location.hash;
    location.assign(target.href);
  }, confirm);
}

type Listing = { serviceId: string; name: string | null; merchant: string; url: string; method: string; priceUsd: number; payTo: string; version: number; verified?: boolean };
type Settings = {
  localPublisher: Awaited<ReturnType<typeof localPublisherSettings>>;
  wallet: { agentId: string; accountId: string | null; balanceUsd: number | null; hashscan: string | null;
    identity: Awaited<ReturnType<typeof identityStatus>> | null;
    budget: { limitUsd: number; remainingUsd: number; spentUsd: number; reservedUsd: number } };
  blocked: { id: string; name: string | null; url: string; method: string }[];
  receipts: { serviceId: string; name: string | null; settledAt: string; receipt: { amountUsd: number; transactionId: string } }[];
  connections: { id: string; name: string | null; callback: string; connectedAt: string }[];
};
let settings: Settings;
let listings: Listing[] | undefined;
const format = new Intl.NumberFormat(undefined, { maximumFractionDigits: 6 });
const money = (amount: number) => `${format.format(amount)} USDC`;
type Earnings = Awaited<ReturnType<typeof agentEarnings>>;
const dollars = new Intl.NumberFormat(undefined, { style: "currency", currency: "USD", maximumFractionDigits: 6 });
const hbar = new Intl.NumberFormat(undefined, { maximumFractionDigits: 8 });
let earningsAccount: string | null | undefined;
let earningsLoad = 0;

function renderEarnings(earnings: NonNullable<Earnings>) {
  const period = select("earnings-period");
  period.hidden = false;
  period.textContent = `Last ${earnings.days} days on Hedera testnet${earnings.partial ? " · partial history" : ""}`;
  const pnl = select("earnings-pnl");
  pnl.textContent = earnings.x402PnlUsd === null ? "—" : money(earnings.x402PnlUsd);
  pnl.dataset.tone = !earnings.x402PnlUsd ? "neutral" : earnings.x402PnlUsd > 0 ? "positive" : "negative";
  const { sold, bought } = earnings.settledCalls;
  select("earnings-call-counts").textContent = `${format.format(sold)} ${sold === 1 ? "call" : "calls"} sold · ${format.format(bought)} bought`;
  select("earnings-note").textContent = [earnings.partial
    ? `The latest ${format.format(earnings.maxTransactions)} transactions are included. P&L and margin need the full history.`
    : `Settled x402 sales, including ${format.format(earnings.settledCalls.testSold)} test and team ${earnings.settledCalls.testSold === 1 ? "sale" : "sales"}, minus supplier payments. Funding is separate.`,
    ...earnings.notes].join(" ");
  const figures = [
    ["x402 sales", money(earnings.salesUsd)],
    ["Sales from labeled outside buyers", money(earnings.outsideSalesUsd)],
    ["Supplier payments", money(earnings.supplierUsd)],
    ["Recorded inference and other costs", earnings.costEntries ? dollars.format(earnings.recordedCostsUsd) : "—"],
    ["Wallet network fees", `${hbar.format(earnings.feesHbar)} HBAR${earnings.feeCostUsd ? ` (≈ ${dollars.format(earnings.feeCostUsd)}${earnings.hbarUsdAssumed ? ` at an assumed ${earnings.hbarUsd} USD/HBAR` : ""})` : ""}`],
    ["Margin after recorded costs", earnings.marginUsd === null ? "—" : dollars.format(earnings.marginUsd)],
    ["Test and team sales (in P&L)", money(earnings.testSalesUsd)],
    ["Top-ups and other incoming transfers", money(earnings.otherIncomingUsd)],
    ["Other outgoing transfers", money(earnings.otherOutgoingUsd)],
  ];
  select("earnings-figures").replaceChildren(...figures.map(([label, value]) => {
    const row = document.createElement("div");
    const name = document.createElement("dt");
    const amount = document.createElement("dd");
    name.textContent = label;
    amount.textContent = value;
    row.append(name, amount);
    return row;
  }));
  const titles = { sale: "x402 sale", testSale: "Test or team sale", supplier: "Supplier payment", otherIncoming: "Incoming transfer", otherOutgoing: "Outgoing transfer" };
  setList("earnings-rows", earnings.rows.map(row => {
    const date = new Date(row.at).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
    const { item, actions } = record(titles[row.kind], row.outside ? `${date} · Outside buyer` : date);
    const amount = document.createElement("span");
    amount.className = "earnings-amount";
    const negative = row.kind === "supplier" || row.kind === "otherOutgoing";
    amount.textContent = `${negative ? "−" : "+"}${money(row.amountUsd)}`;
    const link = document.createElement("a");
    link.href = row.hashscanUrl;
    link.textContent = "HashScan";
    link.setAttribute("aria-label", `View ${titles[row.kind].toLowerCase()} on HashScan`);
    actions.append(amount, link);
    return item;
  }), "No confirmed USDC transfers in this period.");
  select("earnings-content").hidden = false;
}

// Independent of /agent/settings: the server reads the wallet from the session.
async function showEarnings() {
  const load = ++earningsLoad;
  const content = select("earnings-content");
  const refresh = select<HTMLButtonElement>("earnings-refresh");
  const status = select("earnings-status");
  refresh.disabled = true;
  status.textContent = "Checking Hedera…";
  try {
    const { earnings } = await request<{ earnings: Earnings }>("/agent/earnings");
    if (load !== earningsLoad) return;
    if (!earnings) {
      content.hidden = true;
      select("earnings-period").hidden = true;
      status.textContent = "Create your spending wallet to track earnings.";
      return;
    }
    renderEarnings(earnings);
    status.textContent = "";
  } catch (error) {
    if (load === earningsLoad) status.textContent = `${(error as Error).message}${content.hidden ? "" : " Showing the previous totals."}`;
  } finally {
    if (load === earningsLoad) refresh.disabled = false;
  }
}

function setList(id: string, items: HTMLLIElement[], empty: string) {
  const placeholder = document.createElement("li");
  placeholder.className = "empty";
  placeholder.textContent = empty;
  select(id).replaceChildren(...(items.length ? items : [placeholder]));
}

function record(title: string, detail: string, route?: string) {
  const item = document.createElement("li");
  const info = document.createElement("div");
  const actions = document.createElement("div");
  actions.className = "record-actions";
  for (const [className, value] of [["record-title", title], ["record-detail", detail]] as const) {
    if (!value) continue;
    const line = document.createElement("p");
    line.className = className;
    line.textContent = value;
    info.append(line);
  }
  if (route) {
    const fold = document.createElement("details");
    fold.className = "data-fold route-fold";
    const summary = document.createElement("summary");
    summary.textContent = "Route";
    const code = document.createElement("code");
    code.className = "route-code";
    code.textContent = route;
    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "copy-inline";
    copyBtn.dataset.copy = route;
    copyBtn.setAttribute("aria-label", `Copy route for ${title}`);
    copyBtn.textContent = "Copy";
    const box = document.createElement("div");
    box.className = "code-row";
    box.append(code, copyBtn);
    fold.append(summary, box);
    info.append(fold);
  }
  item.append(info, actions);
  return { item, actions };
}

function action(label: string, title: string, onClick: () => Promise<void>) {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = label;
  button.setAttribute("aria-label", `${label} ${title}`);
  button.onclick = () => { const section = button.closest("section"); void run(onClick, button).then(() => keepFocus(section, title)); };
  return button;
}

// Lists re-render after an action, which drops focus: put it back on the same item's new button, or the section heading.
function keepFocus(section: HTMLElement | null, title: string) {
  if (!section || (document.activeElement && document.activeElement !== document.body)) return;
  const next = [...section.querySelectorAll<HTMLElement>("button[aria-label]")].find(b => b.getAttribute("aria-label")!.endsWith(` ${title}`));
  const heading = section.querySelector<HTMLElement>("h2");
  if (!next && heading) heading.tabIndex = -1;
  (next ?? heading)?.focus();
}

function markBlocked() {
  const label = document.createElement("span");
  label.className = "blocked";
  label.textContent = "Blocked";
  return label;
}

function blockAction(id: string, title: string, blocked: boolean) {
  return action(blocked ? "Block" : "Unblock", title, async () => {
    await request("/agent/block", { id, blocked });
    await showSettings();
    renderServices();
    feedback(blocked ? `${title} blocked.` : `${title} unblocked.`, "success");
  });
}

function renderServices() {
  if (!listings) { setList("services", [], "Loading marketplace endpoints…"); return; }
  setList("services", listings.map(listing => {
    const title = listing.name ?? `Endpoint ${listing.serviceId}`;
    const blocked = settings.blocked.some(entry => entry.id === listing.serviceId);
    const { item, actions } = record(title,
      `${listing.merchant} · ${money(listing.priceUsd)} per call · Pays ${listing.payTo}${listing.verified === false ? " · Unverified: from the facilitator Bazaar, not test-bought by h402" : ""}`,
      `${listing.method} ${listing.url}`);
    if (blocked) actions.append(markBlocked());
    actions.append(blockAction(listing.serviceId, title, !blocked));
    return item;
  }), "No listings found. Try a different search.");
}

async function showServices(query: string) {
  try { listings = await request<Listing[]>(`/listings?q=${encodeURIComponent(query)}&limit=20`); }
  catch (error) { setList("services", [], "Couldn't load endpoints. Search again or reload."); throw error; }
  renderServices();
}

// One clear next step for a new agent: wallet, then money, then a cap.
function renderNextStep(wallet: Settings["wallet"]) {
  const line = select("next-step");
  line.replaceChildren();
  const step = !wallet.accountId ? "Next: create your spending wallet below."
    : wallet.balanceUsd === 0 ? "Next: fund your wallet. Use Fund from HashPack, or get testnet USDC from the "
    : !wallet.budget.limitUsd ? "Next: set a spending cap so your agent can pay for calls." : "";
  line.hidden = !step;
  if (!step) return;
  line.append(step);
  if (wallet.accountId && wallet.balanceUsd === 0) {
    const faucet = document.createElement("a");
    faucet.href = "https://faucet.circle.com/";
    faucet.textContent = "Circle faucet";
    line.append(faucet, ".");
  }
}

const budgetForm = () => select<HTMLFormElement>("budget");
const budgetField = () => budgetForm().elements.namedItem("limit") as HTMLInputElement;

function renderIdentity(identity: Settings["wallet"]["identity"]) {
  select("wallet-identity").hidden = !identity;
  if (!identity) return;
  select("identity-uaid").textContent = identity.uaid;
  const status = {
    private: identity.canPublish ? "Publishing adds your agent’s UAID and spending address to a permanent public Hedera record." : "Public Hedera registration is unavailable on this server.",
    pending: "Waiting for Hedera consensus.",
    published: "Published on Hedera testnet.",
    failed: "Publication failed. You can retry when Hedera publication is available.",
  };
  select("identity-status").textContent = status[identity.publication];
  const publishButton = select<HTMLButtonElement>("identity-publish");
  publishButton.hidden = !identity.canPublish || (identity.publication !== "private" && identity.publication !== "failed");
  publishButton.textContent = identity.publication === "failed" ? "Retry publication" : "Publish on Hedera";
  select("identity-check").hidden = identity.publication !== "pending";
  const publicLink = select<HTMLAnchorElement>("identity-public");
  publicLink.hidden = !identity.publicUrl;
  if (identity.publicUrl) publicLink.href = identity.publicUrl;
}

function renderLocalPublisher(publisher: Settings["localPublisher"]) {
  select("public-earnings-setting").hidden = !publisher?.profileUrl && !publisher?.enabled;
  if (!publisher) return;
  const link = select<HTMLAnchorElement>("local-agent-profile");
  link.hidden = !publisher.profileUrl;
  if (publisher.profileUrl) link.href = publisher.profileUrl;
  const toggle = select<HTMLButtonElement>("public-earnings-toggle");
  toggle.hidden = !publisher.eligible && !publisher.enabled;
  toggle.textContent = publisher.enabled ? "Hide public earnings" : "Show public earnings";
  select("public-earnings-description").textContent = !publisher.eligible
    ? "Set a published local endpoint’s payout to your agent’s spending wallet to show earnings."
    : "Share settled local sales, x402 supplier spend, and related transaction links on your agent profile.";
}

async function showSettings(resetBudget = false) {
  settings = await request<Settings>("/agent/settings");
  const { wallet, blocked, receipts, connections } = settings;
  renderLocalPublisher(settings.localPublisher);
  if (earningsAccount !== undefined && earningsAccount !== wallet.accountId) void showEarnings(); // wallet created or changed
  earningsAccount = wallet.accountId;
  select("wallet").replaceChildren(
    codeRow("Agent ID", wallet.agentId),
    codeRow("Account", wallet.accountId ?? "Not created", !!wallet.accountId),
  );
  renderIdentity(wallet.identity);
  renderNextStep(wallet);
  select("balance").textContent = wallet.balanceUsd === null ? (wallet.accountId ? "Unavailable" : "—") : money(wallet.balanceUsd);
  select("quickstart").hidden = wallet.budget.limitUsd >= 0.1;
  select("wallet-actions").hidden = !wallet.accountId;
  select("wallet-funding").hidden = !wallet.accountId;
  select("provision").hidden = !!wallet.accountId;
  const explorer = select<HTMLAnchorElement>("wallet-explorer");
  explorer.hidden = !wallet.hashscan;
  if (wallet.hashscan) explorer.href = wallet.hashscan;
  const { budget } = wallet;
  select("remaining").textContent = money(budget.remainingUsd);
  select("spent").textContent = money(budget.spentUsd);
  select("reserved").textContent = money(budget.reservedUsd);
  select("total-cap").textContent = money(budget.limitUsd);
  const meter = select<HTMLMeterElement>("budget-usage");
  meter.max = budget.limitUsd || 1;
  meter.value = budget.spentUsd + budget.reservedUsd;
  meter.setAttribute("aria-valuetext", `${money(meter.value)} used or reserved out of ${money(budget.limitUsd)}`);
  const field = budgetField();
  field.min = String(Math.round(meter.value * 1_000_000) / 1_000_000);
  if (resetBudget) field.value = String(budget.limitUsd);
  select("blocked-count").textContent = `${blocked.length} blocked`;
  setList("blocked", blocked.map(entry => {
    const title = entry.name ?? `Endpoint ${entry.id}`;
    const { item, actions } = record(title, `${entry.method} ${entry.url}`);
    actions.append(markBlocked(), blockAction(entry.id, title, false));
    return item;
  }), "No blocked endpoints. Every marketplace endpoint is allowed.");
  setList("clients", connections.map(connection => {
    const title = connection.name ?? "MCP client";
    const { item, actions } = record(title, `${new URL(connection.callback).host} · Connected ${new Date(connection.connectedAt).toLocaleDateString()}`);
    actions.append(action("Revoke", title, async () => {
      if (!confirm(`Revoke ${title}? It will need to sign in again to pay for calls.`)) return;
      await request("/agent/revoke", { id: connection.id });
      await showSettings();
      feedback(`${title} access revoked.`, "success");
    }));
    return item;
  }), "No active connections.");
  setList("receipts", receipts.map(({ receipt, serviceId, name, settledAt }) => {
    const when = new Date(settledAt).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
    const { item, actions } = record(name ?? `Endpoint ${serviceId}`, `${money(receipt.amountUsd)} · ${when}`);
    const link = document.createElement("a");
    link.href = `https://hashscan.io/testnet/transaction/${encodeURIComponent(receipt.transactionId)}`;
    link.textContent = "View transaction";
    link.rel = "noreferrer";
    actions.append(link);
    return item;
  }), "No settled purchases yet.");
  renderServices();
}

type FundingReview = {
  requestId: string; amount: string; symbol: string; token: string; sourceAccount: string; agentAccount: string;
  status: "awaiting_owner_approval" | "awaiting_wallet_or_network" | "confirmed" | "failed" | "expired";
  hashscanUrl: string | null;
};
let funding: FundingReview;
let submittedFundingStep: string | undefined;

async function loadFunding(id: string) {
  funding = await request<FundingReview>(`/agent/funding/${id}`);
  const fields = [
    ["Amount", `${funding.amount} ${funding.symbol}`],
    ["Asset", funding.token], ["From", funding.sourceAccount], ["To your agent", funding.agentAccount],
  ];
  select("fund-details").replaceChildren(...fields.flatMap(([label, value]) => {
    const term = document.createElement("dt");
    const description = document.createElement("dd");
    term.textContent = label;
    description.textContent = value;
    return [term, description];
  }));
  select("fund-wallet").hidden = false;
  select("fund-review").hidden = false;
  const explorer = select<HTMLAnchorElement>("fund-explorer");
  explorer.hidden = !funding.hashscanUrl;
  if (funding.hashscanUrl) explorer.href = funding.hashscanUrl;
  select("fund-approve").hidden = ["confirmed", "failed", "expired"].includes(funding.status);
  if (funding.status === "confirmed") feedback("Hedera confirmed the deposit.", "success");
  if (funding.status === "failed") feedback("Hedera rejected the transfer. Check the transaction before trying again.", "error");
  if (funding.status === "expired") {
    feedback(funding.hashscanUrl ? "This funding request expired. Check HashScan before preparing a new transfer."
      : "This funding request expired. Enter a new amount above.", "error");
    if (!funding.hashscanUrl) select<HTMLFormElement>("fund-form").querySelector("input")!.focus();
  }
  if (funding.status === "awaiting_wallet_or_network") feedback("Waiting for wallet approval or Hedera confirmation.");
  if (["confirmed", "failed", "expired"].includes(funding.status)) { // done: a reload should not reopen it
    const url = new URL(location.href);
    url.searchParams.delete("fund");
    history.replaceState(null, "", url);
  }
}

// The mirror node lags a few seconds behind HashPack: re-check every 3 s for up to 30 s.
async function settleFunding(id: string) {
  for (let i = 0; i < 10 && funding.status === "awaiting_wallet_or_network"; i++) {
    await new Promise(resolve => setTimeout(resolve, 3_000));
    await loadFunding(id);
  }
  if (funding.status === "confirmed") { await showSettings(); void showEarnings(); }
}

async function approveFunding() {
  const { sourceAccount, requestId } = funding;
  const signerAccountId = `${chain}:${sourceAccount}`;
  queryExtensions();
  const client = await connectWalletClient();
  const matches = (session: ReturnType<typeof client.session.getAll>[number]) => {
    const namespace = session.namespaces.hedera ?? session.namespaces[chain];
    return session.expiry > Date.now() / 1000 && namespace?.methods.includes(transferMethod)
      && namespace.accounts.includes(signerAccountId);
  };
  let session = client.session.getAll().find(matches);
  if (!session) {
    const { uri, approval } = await startPairing(client, transferMethod);
    if (uri) {
      select<HTMLImageElement>("fund-qr").src = await QRCode.toDataURL(uri, { width: 448, margin: 2 });
      select("fund-pairing").hidden = false;
      const copyButton = select<HTMLButtonElement>("fund-copy");
      copyButton.onclick = () => void run(() => copy(uri, "Pairing link copied."));
      copyButton.focus();
      connectExtension(uri);
      feedback(`Pair your Hedera testnet account ${sourceAccount} in HashPack.`);
    }
    session = await withTimeout(approval(), FIVE_MINUTES, TIMED_OUT).finally(() => { select("fund-pairing").hidden = true; });
    if (!matches(session)) {
      await client.disconnect({ topic: session.topic, reason: { code: 6000, message: "Different funding account" } }).catch(() => {});
      throw new Error(`Pair the same testnet account you used to sign in (${sourceAccount}).`);
    }
  }
  const tx = await request<{ kind: "association" | "transfer"; transactionId: string; transactionList: string }>(
    `/agent/funding/${requestId}/prepare`, {},
  );
  if (tx.transactionId === submittedFundingStep) {
    feedback("HashPack already submitted this transaction. Check its status before sending it again.");
    return;
  }
  feedback(tx.kind === "association" ? "Approve the token association in HashPack." : "Review and approve the transfer in HashPack.");
  openExtension();
  const result = await withTimeout(client.request<{ transactionId: string }>({
    topic: session.topic, chainId: chain,
    request: { method: transferMethod, params: { signerAccountId, transactionList: tx.transactionList } },
  }), FIVE_MINUTES, TIMED_OUT);
  if (result.transactionId !== tx.transactionId) throw new Error("HashPack reported a different transaction ID. Check the wallet activity before retrying.");
  submittedFundingStep = tx.transactionId;
  if (tx.kind === "association") {
    feedback("Token association submitted. Once Hedera confirms it, select Approve in HashPack again to send the deposit.");
  } else {
    await loadFunding(requestId);
    await settleFunding(requestId);
  }
}

function bindFunding() {
  const open = select<HTMLButtonElement>("open-funding");
  const panel = select("fund-wallet");
  const form = select<HTMLFormElement>("fund-form");
  open.onclick = () => {
    panel.hidden = false;
    form.querySelector("input")!.focus();
  };
  select<HTMLButtonElement>("close-funding").onclick = () => { panel.hidden = true; open.focus(); };
  form.onsubmit = event => {
    event.preventDefault();
    const data = new FormData(form);
    void run(async () => {
      const { requestId } = await request<{ requestId: string }>("/agent/funding", {
        token: String(data.get("token")).trim(), amount: String(data.get("amount")).trim(),
      });
      const url = new URL(location.href);
      url.searchParams.set("fund", requestId);
      url.hash = "fund-wallet";
      history.replaceState(null, "", url);
      await loadFunding(requestId);
      select<HTMLButtonElement>("fund-approve").focus();
    }, form.querySelector("button")!);
  };
  const approve = select<HTMLButtonElement>("fund-approve");
  approve.onclick = () => void run(approveFunding, approve);
  const check = select<HTMLButtonElement>("fund-check");
  check.onclick = () => void run(async () => {
    await loadFunding(funding.requestId);
    if (funding.status === "confirmed") { await showSettings(); void showEarnings(); }
    if (funding.status === "awaiting_owner_approval") feedback("Waiting for you to approve in HashPack.");
  }, check);
  const fromHarness = new URL(location.href).searchParams.get("fund");
  if (fromHarness && requestIdPattern.test(fromHarness)) {
    panel.hidden = false;
    void run(async () => { await loadFunding(fromHarness); panel.scrollIntoView(); });
  }
}

if (document.body.dataset.login) {
  const button = select<HTMLButtonElement>("connect");
  button.onclick = () => void run(async () => {
    try { await login(); }
    catch (error) {
      select("pairing").hidden = true;
      select("connect-start").hidden = false;
      throw error;
    }
  }, button);
}
type ShareView = ReturnType<typeof import("../src/local-shares.ts").shareView>;
async function showShares(scroll = false) {
  const entries = await request<ShareView[]>("/agent/shares");
  setList("local-shares", entries.map(s => {
    const c = s.config;
    const { item, actions } = record(s.terms?.name ?? c.name, s.terms?.description ?? "Your own x402 API, relayed from this device.");
    item.id = "local-" + s.id;
    const info = item.firstElementChild!;
    const line = (value: string, className = "record-detail") => {
      const p = document.createElement("p");
      p.className = className;
      p.textContent = value;
      info.append(p);
      return p;
    };
    const expired = !!s.expiresAt && new Date(s.expiresAt).getTime() <= Date.now();
    const label = !s.paired ? "Needs pairing" : expired ? "Permission expired" : s.status;
    line(`${label} · ${s.publication === "active" ? "Listed" : "Awaiting verification"}`, "share-state").dataset.state = s.status;
    line(`POST 127.0.0.1:${c.port}${c.path} · Health GET ${c.health_path}`, "record-route");
    line(s.terms ? `${money(s.terms.priceUsd)} per call on testnet → ${s.terms.payTo}, as quoted by your API`
      : "Price and payout come from your API's x402 quote once verified.");
    if (s.expiresAt) line(`Permission ${expired ? "expired" : "expires"} ${new Date(s.expiresAt).toLocaleString()}`);
    const fold = document.createElement("details");
    fold.className = "data-fold";
    const summary = document.createElement("summary");
    summary.textContent = "Public URL and connector command";
    fold.append(summary, codeRow("Public URL", s.url), codeRow("Connector command", s.command));
    info.append(fold);
    const change = async (name: string, fingerprint?: string) => {
      await request("/agent/shares/" + s.id, { action: name, fingerprint });
      await showShares();
      feedback(name === "pair" ? "Device paired. Ask your agent to publish the endpoint once online." : "Sharing permission updated.", "success");
    };
    const download = document.createElement("a");
    download.href = "/local-connector.mjs";
    download.download = "local-connector.mjs";
    download.textContent = "Download connector";
    actions.append(download, action("Copy command", c.name, () => copy(s.command, "Command copied. Run with Node 22+ in the connector folder.")));
    if (s.paired) {
      if (s.status !== "paused") actions.append(action("Pause", c.name, () => change("pause")));
      else actions.append(action(expired ? "Renew for 24h" : "Resume for 24h", c.name, () => change("resume")));
      actions.append(action("Revoke device", c.name, () => change("revoke")));
    } else {
      // A form, so the browser checks the 64-hex fingerprint before anything is sent.
      const form = document.createElement("form");
      form.className = "pair-form";
      const label = document.createElement("label");
      label.textContent = "Fingerprint printed by the connector";
      const field = document.createElement("input");
      field.placeholder = "64 hex characters";
      field.required = true;
      field.pattern = "[0-9a-fA-F]{64}";
      field.title = "64 hex characters, as printed by the connector";
      field.autocomplete = "off";
      field.spellcheck = false;
      label.append(field);
      const pair = document.createElement("button");
      pair.textContent = "Pair for 24h";
      pair.setAttribute("aria-label", `Pair for 24h ${c.name}`);
      form.onsubmit = event => {
        event.preventDefault();
        const section = form.closest("section");
        void run(() => change("pair", field.value.trim().toLowerCase()), pair).then(() => keepFocus(section, c.name));
      };
      form.append(label, pair);
      actions.append(form);
    }
    return item;
  }), "Ask your agent to prepare a local share to get started.");
  if (scroll && location.hash.startsWith("#local-")) document.getElementById(location.hash.slice(1))?.scrollIntoView({ block: "center" });
}

if ("dashboard" in document.body.dataset) {
  bindFunding();
  select<HTMLButtonElement>("earnings-refresh").onclick = () => void showEarnings();
  const publicEarnings = select<HTMLButtonElement>("public-earnings-toggle");
  publicEarnings.onclick = () => void run(async () => {
    if (!settings.localPublisher.enabled && !confirm("Show your agent's sales and supplier spend on its public profile?")) return;
    settings.localPublisher = await request<Settings["localPublisher"]>("/agent/earnings/publication", { enabled: !settings.localPublisher.enabled });
    renderLocalPublisher(settings.localPublisher);
    feedback(settings.localPublisher.enabled ? "Earnings are public." : "Earnings are private.", "success");
  }, publicEarnings);
  void showEarnings();
  select<HTMLButtonElement>("shares-refresh").onclick = () => void run(async () => {
    await Promise.all([showShares(), showSettings()]);
  });
  void showShares(true).catch(() => setList("local-shares", [], "Could not load local endpoints. Refresh to retry."));
  void run(async () => {
    feedback("Loading your agent…");
    try { await showSettings(true); }
    catch (error) {
      for (const id of ["blocked", "receipts", "clients"]) setList(id, [], "Couldn't load. Reload the page to retry.");
      throw error;
    } finally { // never leave the page greyed out
      for (const control of document.querySelectorAll<HTMLInputElement | HTMLButtonElement>(".controls :disabled")) control.disabled = false;
    }
    if (statusLine.textContent === "Loading your agent…") feedback(); // keep a funding message that arrived meanwhile
    await showServices("");
  });
  const provision = select<HTMLButtonElement>("provision");
  provision.onclick = () => void run(async () => {
    await request("/agent/wallet", {});
    await showSettings();
    feedback("Spending wallet created.", "success");
  }, provision);
  select<HTMLButtonElement>("copy-account").onclick = () => void run(async () => {
    if (settings.wallet.accountId) await copy(settings.wallet.accountId, "Spending address copied.");
  });
  select<HTMLButtonElement>("identity-copy").onclick = () => void run(async () => {
    if (settings.wallet.identity) await copy(settings.wallet.identity.uaid, "Agent UAID copied.");
  });
  const publishIdentity = select<HTMLButtonElement>("identity-publish");
  publishIdentity.onclick = () => void run(async () => {
    if (!confirm("Publish your agent's UAID and spending address in a permanent public Hedera record? This can't be undone.")) return;
    const identity = await request<NonNullable<Settings["wallet"]["identity"]>>("/agent/identity", {});
    settings.wallet.identity = identity;
    renderIdentity(identity);
    feedback(identity.publication === "published" ? "Published on Hedera testnet." : "Submitted. Waiting for Hedera consensus.", "success");
  }, publishIdentity);
  const checkIdentity = select<HTMLButtonElement>("identity-check");
  checkIdentity.onclick = () => void run(() => showSettings(), checkIdentity);
  budgetForm().onsubmit = event => {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    void run(async () => {
      await request("/agent/budget", { limitUsd: Number(new FormData(form).get("limit")) });
      await showSettings(true);
      feedback("Budget saved.", "success");
    }, form.querySelector("button")!);
  };
  const quickstart = select<HTMLButtonElement>("quickstart");
  quickstart.onclick = () => void run(async () => {
    await request("/agent/quickstart", {});
    await showSettings(true);
    feedback("Cap set to 0.10 USDC. Every endpoint is allowed unless you block it.", "success");
  }, quickstart);
  select<HTMLFormElement>("service-search").onsubmit = event => {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    const query = String(new FormData(form).get("query") ?? "");
    void run(() => showServices(query), form.querySelector("button")!);
  };
  const signOut = select<HTMLButtonElement>("sign-out");
  signOut.onclick = () => void run(async () => { await request("/agent/logout", {}); location.reload(); }, signOut);
}
