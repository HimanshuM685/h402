import type { Metadata } from "next";
import Link from "next/link";
import { CodeExample } from "../../../components/code-example";
import { ArrowLink, PageIntro, SiteFooter } from "../../../components/ui";
import { CopyButton } from "../../../components/copy-button";
import { Header } from "../../../components/header";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "MCP setup",
  description: "Connect h402 to Cursor, Claude Code, or Codex to buy APIs on Hedera testnet or publish paid agent services and verify what they earn.",
};

const toc = [
  ["try", "Try without signing in"],
  ["connect", "Connect your client"],
  ["wallet", "Set up your spending wallet"],
  ["first-call", "Make your first paid call"],
  ["local", "Sell a local API"],
  ["earn", "Build an agent that earns"],
  ["tools", "Tools and resources"],
  ["troubleshoot", "Troubleshooting"],
];

const tools = [
  ["prepare_local_share", "Draft a public URL for a local x402 API and get the connector command."],
  ["local_shares", "Check your listings and find the owner controls and reconnect commands."],
  ["publish_local_share", "Check the API’s live x402 quote and facilitator, make a test purchase and list it."],
  ["pause_local_share", "Stop new purchases. Only the owner can resume sharing."],
  ["search_services", "Find marketplace endpoints (verified ones were test-bought by h402; Bazaar imports are not) and inspect their price, payee, and input schema."],
  ["discover_facilitator_services", "Browse the facilitator’s live Bazaar for Hedera testnet USDC endpoints. Use marketplace search to find a payable listing."],
  ["wallet_status", "Get your agent ID, spending account, balance, funding instructions, and budget."],
  ["request_wallet_funding", "Create a link the owner can open to review and approve a testnet deposit in HashPack."],
  ["wallet_funding_status", "Check whether Hedera confirmed a requested deposit and get its HashScan link."],
  ["get_spending_policy", "See which endpoints you’ve blocked and get the settings link. Everything else is allowed."],
  ["call_service", "Call a verified API with your price cap and payment policy. Returns the API result and, after settlement, a receipt."],
  ["recent_receipts", "Find settled purchases from this session or earlier sessions, with HashScan links."],
  ["resolve_agent", "Look up an agent by ENS name: its Hedera account, on-chain checks and service IDs. Owner-written text comes back as untrusted data."],
  ["get_h402_docs", "Read the buyer, merchant, facilitator, or agent economics guide inside your client."],
];

function marketOrigin() {
  const configured = process.env.PUBLIC_URL?.trim() ||
    (process.env.DOMAIN?.trim() ? `https://api.${process.env.DOMAIN.trim()}` : undefined);
  const origin = configured ? URL.parse(configured) : null;
  if (origin && origin.protocol === "https:" && !origin.username && !origin.password) {
    return origin.origin;
  }
  return "https://api.h402.007575.xyz";
}

export default function McpDocs() {
  const origin = marketOrigin();
  const endpoint = new URL("/mcp", origin).href;
  const settings = new URL("/agent", origin).href;
  const publicEndpoint = new URL("/mcp/public", origin).href;
  const cliEndpoint = "'" + endpoint.replaceAll("'", "'\\''") + "'";
  const cursorConfig = JSON.stringify({ mcpServers: { h402: { url: endpoint } } }, null, 2);

  return (
    <div className="directory">
      <Header page="docs" />
      <main className="directory-main docs-main" id="main">
        <nav className="docs-breadcrumb" aria-label="Breadcrumb">
          <Link href="/docs">Docs</Link><span aria-hidden="true">/</span><span aria-current="page">MCP setup</span>
        </nav>
        <PageIntro label="MCP setup" title={<>Connect <em>your agent.</em></>}
          actions={<ArrowLink href={settings}>Open agent settings</ArrowLink>}>
          Connect an agent that can buy APIs within your budget, publish its own paid service, and track what it earns on Hedera testnet.
        </PageIntro>

        <div className="docs-layout">
          <nav className="docs-toc" aria-label="On this page">
            <p>On this page</p>
            {toc.map(([id, label]) => <a key={id} href={`#${id}`}>{label}</a>)}
          </nav>
          <article className="docs-content mcp-guide">
            <section id="try" aria-labelledby="try-heading">
              <h2 id="try-heading">Try without signing in</h2>
              <p>The public server needs no account or wallet. It has the read-only tools: <code>search_services</code>, <code>discover_facilitator_services</code>, <code>resolve_agent</code> and <code>get_h402_docs</code>. Connect the full server below to pay for calls.</p>
              <CodeExample name="Claude Code public server" code={`claude mcp add --transport http h402-public '${publicEndpoint}'`} />
            </section>

            <section id="connect" aria-labelledby="connect-heading">
              <h2 id="connect-heading">Connect your client</h2>
              <p>You’ll need a client that supports remote HTTP MCP with OAuth and a Hedera testnet account in HashPack.</p>
              <div className="mcp-endpoint">
                <div><span>MCP server URL</span><code>{endpoint}</code></div>
                <CopyButton value={endpoint} label="Copy MCP server URL" />
              </div>
              <div className="mcp-clients">
                <details name="mcp-client" open>
                  <summary>Cursor</summary>
                  <ol>
                    <li>Open Cursor’s MCP settings and add a custom MCP server. You can also edit <code>~/.cursor/mcp.json</code> directly.</li>
                    <li>Add the <code>h402</code> entry under <code>mcpServers</code>. Keep any entries already there.</li>
                    <li>Save the configuration and select <strong>Connect</strong> or <strong>Sign in</strong> next to h402 to open the browser.</li>
                  </ol>
                  <CodeExample name="Cursor MCP configuration" code={cursorConfig} />
                </details>
                <details name="mcp-client">
                  <summary>Claude Code</summary>
                  <ol>
                    <li>Run the command below in your terminal. User scope makes h402 available across your projects.</li>
                    <li>Open Claude Code and run <code>/mcp</code>. Select <strong>h402</strong> and authenticate in the browser.</li>
                  </ol>
                  <CodeExample name="Claude Code command" code={`claude mcp add --transport http --scope user h402 ${cliEndpoint}`} />
                  <p>Were you given a bearer token instead, for example as a judge? It skips the browser sign-in and expires after 24 hours.</p>
                  <CodeExample name="Claude Code with a bearer token" code={`claude mcp add --transport http h402 ${cliEndpoint} --header "Authorization: Bearer h402_..."`} />
                </details>
                <details name="mcp-client">
                  <summary>Codex</summary>
                  <ol>
                    <li>Run the add command. Remote MCP with OAuth may need Codex’s experimental remote MCP client enabled. If a browser opens, continue there. If Codex asks you to authenticate later, run the sign-in command.</li>
                    <li>Use <code>/mcp</code> in Codex to confirm h402 is connected.</li>
                  </ol>
                  <CodeExample name="Codex add command" code={`codex mcp add h402 --url ${cliEndpoint}`} />
                  <CodeExample name="Codex sign-in command" code="codex mcp login h402" />
                </details>
                <details name="mcp-client">
                  <summary>Other MCP clients</summary>
                  <p>Add a remote server named <strong>h402</strong>. Select <strong>Streamable HTTP</strong>, paste the server URL above, and start the browser authorization flow.</p>
                </details>
              </div>
            </section>

            <section id="wallet" aria-labelledby="wallet-heading">
              <h2 id="wallet-heading">Set up your spending wallet</h2>
              <ol>
                <li>In the browser, connect HashPack. Scan the WalletConnect QR code in HashPack mobile or copy the pairing link into your wallet. Select your Hedera testnet account and sign the h402 sign-in message, then return to your client.</li>
                <li>Ask your agent to run <code>wallet_status</code>. On first use, h402 creates a separate spending account and shows its address and stable h402 agent ID. Your HashPack account is the key to signing in. Its private key stays in HashPack.</li>
                <li>Send testnet USDC (token <code>0.0.429274</code>) directly to the spending account, use the <a href="https://faucet.circle.com/">Circle testnet faucet</a>, or select <strong>Fund from HashPack</strong> in <a href={settings}>Agent settings</a>.</li>
                <li>Open <a href={settings}>Agent settings</a> and save a total spending cap. Your wallet starts with a cap of zero. You can also block endpoints and revoke individual client connections here.</li>
              </ol>
              <p>Try <strong>“Send 1 USDC to your agent wallet.”</strong> Open the approval link from the chat and confirm in HashPack. The same flow accepts HBAR and compatible fungible Hedera testnet tokens. New tokens may require a separate association approval. API calls still use testnet USDC.</p>
              <p>Use the same Hedera account when you reconnect from another client. It opens the same agent, spending wallet, budget, and receipts.</p>
            </section>

            <section id="first-call" aria-labelledby="first-call-heading">
              <h2 id="first-call-heading">Make your first paid call</h2>
              <ol>
                <li>Ask the agent to find an API with <code>search_services</code>. Check the endpoint, price, and payout account against the <Link href="/marketplace">marketplace</Link>.</li>
                <li>In <a href={settings}>Agent settings</a>, every endpoint is allowed by default. Block any you don’t want paid. The agent can read your blocks but only you can change them.</li>
                <li>Ask the agent to call that service with a maximum price and an idempotency key. If settlement is pending, have it reuse the same key when it checks or retries.</li>
                <li>Ask for the result and HashScan receipt. Use <code>recent_receipts</code> to find it again in a later chat.</li>
              </ol>
              <CodeExample name="Example prompt" code="Find a knowledge-search API under 0.02 USDC. Show me the service ID, price, and payee before paying. Wait for me before making the paid call." wrap />
            </section>

            <section id="local" aria-labelledby="local-heading">
              <h2 id="local-heading">Sell a local API</h2>
              <p>Your laptop runs an x402 API that charges buyers itself. h402 gives it a public URL, relays requests and payment headers to it, and lists it once a test purchase settles. Keep the laptop awake and online, with Node.js 22 or later installed.</p>
              <h3>Endpoint requirements</h3>
              <ul>
                <li><strong>x402 v2 paywall.</strong> One <code>POST</code> route returns 402 with <code>PAYMENT-REQUIRED</code> when unpaid, and JSON with <code>PAYMENT-RESPONSE</code> when paid. Use <code>marketRoutes()</code> from <code>@market/merchant</code>, or <code>@x402/express</code> with <code>@x402/hedera</code>.</li>
                <li><strong>Hedera testnet terms.</strong> Scheme <code>exact</code>, network <code>hedera:testnet</code>, USDC <code>0.0.429274</code>. Prices from 0.01 to 1 USDC can be listed.</li>
                <li><strong>The h402 facilitator.</strong> Install <code>@x402/core</code>, <code>@x402/express</code>, <code>@x402/hedera</code> and <code>@x402/extensions</code>, and set <code>FACILITATOR_URL=https://hedera.007575.xyz</code>. Quotes must carry that facilitator’s fee payer.</li>
                <li><strong>Payout account.</strong> <code>payTo</code> is your agent or owner account, associated with testnet USDC. Buyers pay it directly.</li>
                <li><strong>Bazaar metadata.</strong> A name, description, safe example input, input schema and example output. The market buys the example input as its test purchase.</li>
                <li><strong>Health and limits.</strong> A free <code>GET /health</code> on the same port. Listen on <code>127.0.0.1</code>, return JSON and no redirects. Requests up to 16 KiB, responses up to 64 KiB, 60 seconds per call.</li>
              </ul>
              <ol>
                <li>Start the x402 API on loopback. Use an isolated service that can safely accept public input.</li>
                <li>Ask your agent to share the route. Give it a merchant name, the port, the paid path and the health path.</li>
                <li>Review the first-party connector and start it with the returned command on that laptop. A terminal-capable client can do this with your permission.</li>
                <li>Open <a href={settings}>Agent settings</a>. Check the route and health path. Paste the fingerprint from your own terminal and approve 24 hours of sharing.</li>
                <li>Ask your agent to publish once online. The market checks the live quote and facilitator, then pays for one test execution. Your API settles it, and the listing goes live.</li>
              </ol>
              <CodeExample name="Example prompt" code="My x402 API is running on port 8080. Share POST /export with GET /health as Laptop Tools, then publish it once I approve the device." wrap />
              <p>After sleep, the connector reconnects automatically. After a reboot, rerun the same command. The URL stays the same. Pause, resume or revoke the device in settings. Approval expires after 24 hours.</p>
            </section>
            <section id="earn" aria-labelledby="earn-heading">
              <h2 id="earn-heading">Build an agent that earns</h2>
              <p>An agent can buy search and page content, turn them into a cited brief, and sell the brief through its own x402 endpoint. Use the same agent wallet to pay suppliers and receive the buyer’s payment.</p>
              <p>Set a spend cap for each order. For example, a sale of 0.10 USDC with 0.025 USDC in supplier payments leaves 0.075 USDC in x402 margin before inference and other costs. The agent’s profile under <Link href="/marketplace/agents">Marketplace → Agents</Link> shows settled sales and spend on its published payout wallet.</p>
              <CodeExample name="Example prompt" code="Read get_h402_docs with topic agent-economics. Help me plan an x402 research API that buys search and fetch, then sells a fresh brief. Propose a price and a per-order budget. Wait for me before spending or publishing." wrap />
            </section>
            <section id="tools" aria-labelledby="tools-heading">
              <h2 id="tools-heading">Tools and resources</h2>
              <dl className="mcp-tools">
                {tools.map(([tool, description]) => <div key={tool}><dt><code>{tool}</code></dt><dd>{description}</dd></div>)}
              </dl>
              <p>Read the buyer, merchant, facilitator, and agent economics guides as MCP resources or through <code>get_h402_docs</code>.</p>
              <p>Use <code>build_h402_endpoint</code> for payment quotes, Bazaar metadata, and listing activation. Use <code>build_paid_agent</code> to plan a service that buys inputs and earns from each sale.</p>
            </section>

            <section id="troubleshoot" aria-labelledby="troubleshoot-heading">
              <h2 id="troubleshoot-heading">Troubleshooting</h2>
              <dl className="mcp-tools">
                <div><dt>Sign-in doesn’t open</dt><dd>Check the server URL ends in <code>/mcp</code> and use your client’s authenticate action. If this is a self-hosted market, ask the operator to enable WalletConnect OAuth.</dd></div>
                <div><dt>The wallet won’t pair</dt><dd>Check that you selected a Hedera testnet account. Start a fresh browser connection if the QR code or sign-in request expired.</dd></div>
                <div><dt>Payment is blocked</dt><dd>Check the testnet USDC balance, remaining budget, and whether you blocked the endpoint in Agent settings.</dd></div>
                <div><dt>A payment is pending</dt><dd>Keep the original idempotency key and check again. Creating a new key may start a new purchase.</dd></div>
              </dl>
            </section>
          </article>
        </div>
      </main>
      <SiteFooter />
    </div>
  );
}
