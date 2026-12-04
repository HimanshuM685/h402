import { SignClient } from "@walletconnect/sign-client";
import QRCode from "qrcode";

const chain = "hedera:testnet";
const method = "hedera_signMessage";
const select = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const statusLine = select("status");

async function request<T>(url: string, body?: object): Promise<T> {
  const response = await fetch(url, body === undefined ? undefined : {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? "The request failed.");
  return data;
}

async function run(action: () => Promise<void>, button?: HTMLButtonElement) {
  if (button) button.disabled = true;
  statusLine.textContent = "";
  try { await action(); }
  catch (error) { statusLine.textContent = error instanceof Error ? error.message : "Something went wrong. Try again."; }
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
  if (event.data?.type === "hedera-extension-response" && event.data.metadata?.id) extensionId ??= event.data.metadata.id;
});
const queryExtensions = () => window.postMessage({ type: "hedera-extension-query" }, location.origin);
setTimeout(queryExtensions, 200); // extension content scripts can load after this module
const openExtension = () => { if (extensionId) window.postMessage({ type: `hedera-extension-open-${extensionId}` }, location.origin); };

const FIVE_MINUTES = 5 * 60_000;
const TIMED_OUT = "Timed out waiting for the wallet. Click Connect wallet to try again.";

async function login() {
  const { project, login: id } = document.body.dataset;
  statusLine.textContent = "Opening WalletConnect…";
  queryExtensions();
  const client = await withTimeout(SignClient.init({ projectId: project!, metadata: {
    name: "h4o2", description: "Connect your Hedera testnet account to your h4o2 agent.", url: location.origin, icons: [],
  } }), 15_000, `Couldn't reach WalletConnect. Check WALLETCONNECT_PROJECT_ID and that ${location.host} is in the Reown project's allowed domains.`);
  const { uri, approval } = await withTimeout(client.connect({ requiredNamespaces: {
    hedera: { chains: [chain], methods: [method], events: [] },
  } }), 15_000, "WalletConnect didn't return a pairing link. Try again.");
  if (uri) {
    select<HTMLImageElement>("pairing-qr").src = await QRCode.toDataURL(uri, { width: 240, margin: 2 });
    select("pairing").hidden = false;
    select<HTMLButtonElement>("copy-link").onclick = () => void run(async () => {
      await navigator.clipboard.writeText(uri);
      statusLine.textContent = "Pairing link copied.";
    });
    if (extensionId) window.postMessage({ type: `hedera-extension-connect-${extensionId}`, pairingString: uri }, location.origin);
    statusLine.textContent = extensionId ? "Approve the connection in your wallet extension, or scan the QR code." : "Scan the QR code with HashPack, or copy the pairing link into your wallet.";
  }
  const session = await withTimeout(approval(), FIVE_MINUTES, TIMED_OUT);
  select("pairing").hidden = true;
  const walletAccounts = session.namespaces.hedera?.accounts ?? session.namespaces[chain]?.accounts ?? [];
  const accounts = [...new Set(walletAccounts.filter(a => /^hedera:testnet:0\.0\.[1-9]\d{0,18}$/.test(a)))];
  if (!accounts.length) throw new Error("Pair a Hedera testnet account in your wallet.");
  const accountSelect = select<HTMLSelectElement>("wallet-account");
  accountSelect.replaceChildren(...accounts.map(a => new Option(a.slice(chain.length + 1), a)));
  select("account-label").hidden = false;
  select<HTMLButtonElement>("connect").hidden = true;
  statusLine.textContent = "Choose the account that should own this agent.";
  const confirm = select<HTMLButtonElement>("confirm-account");
  confirm.onclick = () => void run(async () => {
    const signerAccountId = accountSelect.value;
    const body = { id, account: signerAccountId.slice(chain.length + 1) };
    const { message } = await request<{ message: string }>("/agent/login/challenge", body);
    statusLine.textContent = "Approve the sign-in message in your wallet.";
    openExtension();
    const { signatureMap } = await withTimeout(client.request<{ signatureMap: string }>({
      topic: session.topic, chainId: chain, request: { method, params: { signerAccountId, message } },
    }), FIVE_MINUTES, TIMED_OUT);
    const { redirectTo } = await request<{ redirectTo: string }>("/agent/login/complete", { ...body, signatureMap });
    void client.disconnect({ topic: session.topic, reason: { code: 6000, message: "Sign-in complete" } }).catch(() => {});
    const target = new URL(redirectTo, location.origin);
    if (target.protocol === "cursor:") {
      const link = select<HTMLAnchorElement>("return-client");
      link.href = target.href;
      link.hidden = false;
      select("account-label").hidden = true;
      statusLine.textContent = "Wallet confirmed.";
      return;
    }
    location.assign(target.href);
  }, confirm);
}

type Listing = { serviceId: string; name: string | null; merchant: string; url: string; method: string; priceUsd: number; payTo: string; version: number };
type Settings = {
  wallet: { agentId: string; accountId: string | null; balanceUsd: number | null; fund: string | null; budget: { limitUsd: number; remainingUsd: number } };
  approved: { id: string; version: number; name: string | null; url: string; method: string; current: boolean }[];
  receipts: { serviceId: string; receipt: { amountUsd: number; transactionId: string } }[];
  connections: { id: string; name: string | null; callback: string; connectedAt: string }[];
};
let settings: Settings;
let listingQuery = "";
const money = (amount: number) => `${amount} USDC`;

function setList(id: string, items: HTMLLIElement[], empty: string) {
  const placeholder = document.createElement("li");
  placeholder.textContent = empty;
  select(id).replaceChildren(...(items.length ? items : [placeholder]));
}

function listItem(text: string, action?: string, onClick?: () => Promise<void>) {
  const item = document.createElement("li");
  item.append(text);
  if (action && onClick) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = action;
    button.onclick = () => void run(onClick, button);
    item.append(" ", button);
  }
  return item;
}

async function showServices() {
  const listings = await request<Listing[]>(`/listings?q=${encodeURIComponent(listingQuery)}&limit=20`);
  setList("services", listings.map(l => {
    const approved = settings.approved.some(a => a.id === l.serviceId && a.current);
    const text = `${l.merchant} · ${l.name ?? l.url} · ${l.method} ${l.url} · ${money(l.priceUsd)} · pays ${l.payTo}`;
    return listItem(approved ? `${text} · Approved` : text, approved ? undefined : "Approve", async () => {
      await request("/agent/approval", { id: l.serviceId, version: l.version, approved: true });
      await showSettings();
    });
  }), "No listings found.");
}

async function showSettings() {
  settings = await request<Settings>("/agent/settings");
  const { wallet, approved, receipts, connections } = settings;
  const details = Object.entries({
    "Agent ID": wallet.agentId, "Wallet": wallet.accountId ?? "Pending",
    "Balance": wallet.balanceUsd === null ? "Unavailable" : money(wallet.balanceUsd),
    "Budget remaining": money(wallet.budget.remainingUsd),
  }).flatMap(([key, value]) => {
    const dt = document.createElement("dt");
    const dd = document.createElement("dd");
    dt.textContent = key;
    dd.textContent = value;
    return [dt, dd];
  });
  select("wallet").replaceChildren(...details);
  select("fund").textContent = wallet.fund;
  select("provision").hidden = !!wallet.accountId;
  select<HTMLFormElement>("budget").querySelector<HTMLInputElement>("input")!.value = String(wallet.budget.limitUsd);
  setList("approved", approved.map(a => listItem(`${a.name ?? a.url} · ${a.method} · ${a.current ? "Approved" : "Approval expired"}`, "Remove", async () => {
    await request("/agent/approval", { id: a.id, version: a.version, approved: false });
    await showSettings();
  })), "No endpoints approved.");
  setList("clients", connections.map(c => listItem(`${c.name ?? "MCP client"} · ${new URL(c.callback).host} · ${new Date(c.connectedAt).toLocaleDateString()}`, "Revoke", async () => {
    await request("/agent/revoke", { id: c.id });
    await showSettings();
  })), "No active connections.");
  setList("receipts", receipts.map(({ receipt, serviceId }) => {
    const item = listItem(`Endpoint ${serviceId} · ${money(receipt.amountUsd)} · `);
    const link = document.createElement("a");
    link.href = `https://hashscan.io/testnet/transaction/${encodeURIComponent(receipt.transactionId)}`;
    link.textContent = "View transaction";
    link.rel = "noreferrer";
    item.append(link);
    return item;
  }), "No settled purchases yet.");
  await showServices();
}

if (document.body.dataset.login) {
  const button = select<HTMLButtonElement>("connect");
  button.onclick = () => void run(login, button);
}
if ("dashboard" in document.body.dataset) {
  void run(showSettings);
  const provision = select<HTMLButtonElement>("provision");
  provision.onclick = () => void run(async () => { await request("/agent/wallet", {}); await showSettings(); }, provision);
  select<HTMLFormElement>("budget").onsubmit = event => {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    void run(async () => {
      await request("/agent/budget", { limitUsd: Number(new FormData(form).get("limit")) });
      await showSettings();
      statusLine.textContent = "Budget saved.";
    }, form.querySelector("button")!);
  };
  select<HTMLFormElement>("service-search").onsubmit = event => {
    event.preventDefault();
    listingQuery = String(new FormData(event.currentTarget as HTMLFormElement).get("query") ?? "");
    void run(showServices);
  };
  const signOut = select<HTMLButtonElement>("sign-out");
  signOut.onclick = () => void run(async () => { await request("/agent/logout", {}); location.reload(); }, signOut);
}
