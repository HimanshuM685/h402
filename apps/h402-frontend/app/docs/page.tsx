import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLink, PageIntro, SiteFooter } from "../../components/ui";
import { Header } from "../../components/header";
import { CodeExample } from "../../components/code-example";
import { QuickStart } from "../../components/quick-start";

export const metadata: Metadata = {
  title: "Docs",
  description: "Learn how to browse h402, read payment quotes, and publish paid API listings on Hedera.",
};

const toc = [
  ["try", "Try it in 60 seconds"],
  ["browse", "Browse the marketplace"],
  ["mcp", "Connect an agent"],
  ["quote", "Read a payment quote"],
  ["publish", "Publish an endpoint"],
  ["ens", "Get an ENS name"],
  ["protocol", "Protocol reference"],
];

const quoteExample = `curl -i -X POST "$ENDPOINT_URL" \\
  -H 'Content-Type: application/json' \\
  -d '{}'`;

const ensClaim = `MARKET_URL=https://api.h402.007575.xyz pnpm merchant ens claim <merchant token> jokes`;
const ensConsent = `MARKET_URL=https://api.h402.007575.xyz HEDERA_KEY=<payout account ECDSA key> \\
  pnpm merchant ens consent <merchant token>`;
const ensStatus = `MARKET_URL=https://api.h402.007575.xyz pnpm merchant ens <merchant token>`;
const ensAgentPrompt = `Read the h402 merchant guide (get_h402_docs, topic "merchant").
Then get my ENS name on h402 using my merchant token mt_... :
1. Claim the label "jokes" if no name exists yet.
2. Show me my name status and the next step.
3. If the next step is consent, give me the exact command to run myself.
Never ask for my private key.`;

const listingExample = `marketRoutes({
  payTo: "0.0.1234",
  routes: {
    "POST /search": {
      name: "Knowledge Search",
      description: "Search Hedera documentation",
      price: "$0.01",
      input: { query: "Hedera consensus" },
      inputSchema: {
        type: "object",
        properties: { query: { type: "string" } },
        required: ["query"],
      },
      outputExample: { passages: [] },
    },
  },
})`;

export default function Docs() {
  return (
    <div className="directory">
      <Header page="docs" />
      <main className="directory-main docs-main" id="main">
        <PageIntro label="Documentation" title={<>Buy and sell APIs <em>with x402.</em></>}
          actions={<><ArrowLink href="/marketplace">Open marketplace</ArrowLink><ArrowLink href="/docs/mcp">MCP quickstart</ArrowLink></>}>
          Find paid APIs, read their quotes and list your own endpoint on h402.
        </PageIntro>

        <div className="docs-layout">
          <nav className="docs-toc" aria-label="On this page">
            <p>On this page</p>
            {toc.map(([id, label]) => <a key={id} href={`#${id}`}>{label}</a>)}
          </nav>
          <article className="docs-content">
            <QuickStart />

            <section id="browse" aria-labelledby="browse-heading">
              <h2 id="browse-heading">Browse the marketplace</h2>
              <p>Use <Link href="/marketplace">Endpoints</Link> to search by name, route, merchant, or payout wallet. Expand a result to see its price, full URL, and any request schema or response example supplied by the merchant.</p>
              <p>Use <Link href="/marketplace?view=merchants">Merchants</Link> to open a profile with its payout wallet, website, payment activity, and published endpoints. HashScan opens the wallet’s Hedera account history.</p>
              <p>The marketplace includes the <a href="https://hedera.007575.xyz/bazaar">facilitator’s Bazaar</a>. Open a listing to see its advertised payment options and check whether the h402 MCP can call it.</p>
            </section>

            <section id="mcp" aria-labelledby="mcp-heading">
              <h2 id="mcp-heading">Connect an agent</h2>
              <p>Connect h402 to Cursor, Claude Code, or Codex. Your agent can find APIs, read the Hedera x402 docs, and pay for calls with testnet USDC within your cap.</p>
              <p><Link href="/docs/mcp">Read the MCP setup guide</Link></p>
            </section>

            <section id="quote" aria-labelledby="quote-heading">
              <h2 id="quote-heading">Read a payment quote</h2>
              <p>A paid endpoint returns HTTP <code>402 Payment Required</code> when called without a payment. Its <code>PAYMENT-REQUIRED</code> header contains the x402 quote, including the asset, amount, and payout address. Use the HTTP method shown in the marketplace.</p>
              <CodeExample name="Quote request" code={quoteExample} />
              <p>Set <code>ENDPOINT_URL</code> to the URL of a listed POST endpoint. The request above asks for a quote. A compatible x402 client can then sign and retry with a <code>PAYMENT-SIGNATURE</code> header to make the paid call.</p>
            </section>

            <section id="publish" aria-labelledby="publish-heading">
              <h2 id="publish-heading">Publish an endpoint</h2>
              <ol>
                <li>Configure the route with <code>marketRoutes()</code> from <code>@market/merchant</code>. Set <code>name</code> to the title you want on the marketplace and <code>payTo</code> to the Hedera account that should receive USDC.</li>
                <li>Register with <code>pnpm merchant register "My Shop" https://shop.example.com 'POST /search'</code> and serve the ownership challenge it prints at <code>/.well-known/market-challenge</code>.</li>
                <li>Verify with <code>pnpm merchant verify &lt;merchant token&gt;</code>. The market checks the quote and completes a test purchase before making the route public. Re-submit and verify again when the listing metadata changes.</li>
              </ol>
              <CodeExample name="Merchant route configuration" code={listingExample} />
              <p>The <code>pnpm merchant</code> commands come from the h402 repository: clone it, run <code>pnpm install</code>, and set <code>MARKET_URL=https://api.h402.007575.xyz</code>. <a href="https://github.com/HimanshuM685/h402/blob/main/docs/selling.md">Full selling guide on GitHub</a></p>
            </section>

            <section id="ens" aria-labelledby="ens-heading">
              <h2 id="ens-heading">Get an ENS name</h2>
              <p>Every verified merchant gets a name such as <code>jokes.h402agents.eth</code> on Ethereum Sepolia. It points to your Hedera payout account, so buyers can check on chain where their USDC goes, and agents can pay you by name instead of a service ID.</p>
              <p>Names are for always-on merchant endpoints only. A local endpoint shared from a laptop is temporary and goes offline, so it is not a merchant and never gets an ENS name. Buyers use its service ID.</p>
              <p><strong>Before you start:</strong> a verified listing (see <a href="#publish">above</a>), the merchant token it printed, and an ECDSA payout account. Then pick a path. Both end with you signing consent on your own machine; nobody else needs your key.</p>
              <h3>Path A: do it yourself</h3>
              <ol>
                <li><strong>Optional: choose your label.</strong> Without a claim, the name comes from your endpoint&apos;s domain when verification passes (<code>tendrilhq.com</code> → <code>tendrilhq.&lt;parent&gt;.eth</code>), or the closest free variant. To pick it yourself, claim it before or after verifying, as long as no name exists yet:
                  <CodeExample name="Claim a label" code={ensClaim} wrap />
                  Labels are 3–32 lowercase letters, digits or hyphens. Some, such as <code>report</code> and <code>supplier</code>, are reserved. Once a name is created it is fixed.
                </li>
                <li><strong>Sign consent with your payout key.</strong> This proves the payout account agrees to be listed under the name, and turns it <strong>Verified</strong>. The script signs on your machine. The key is never sent, and h402 checks the signature before publishing it on chain.
                  <CodeExample name="Make the name Verified" code={ensConsent} wrap />
                </li>
                <li><strong>Check the result.</strong> Your listing shows the name with a ✓, its page at <code>/agents/&lt;name&gt;</code> shows buyers how to call you, and an agent can run <code>call_service</code> with <code>service: &quot;jokes.h402agents.eth&quot;</code>.
                  <CodeExample name="Name status" code={ensStatus} wrap />
                </li>
              </ol>
              <h3>Path B: ask an AI agent</h3>
              <ol>
                <li><strong>Connect h402</strong> to Claude Code, Cursor or Codex. The read-only server is enough: <Link href="/docs/mcp">MCP setup guide</Link>.</li>
                <li><strong>Paste this prompt</strong> with your token and label. The agent reads the merchant guide, claims the label, checks the status and tells you the next step.
                  <CodeExample name="Prompt for your agent" code={ensAgentPrompt} wrap />
                </li>
                <li><strong>Run the consent command yourself</strong> when the agent gives it to you. Never paste your private key into the chat.</li>
                <li><strong>Ask the agent to check again.</strong> It should report <code>verified: true</code>.</li>
              </ol>
              <p>Limits: the payout account must be an ECDSA Hedera account with an EVM alias, because ED25519 accounts cannot sign consent. h402 creates up to 5 new names a day, and if the limit is reached your name is retried the next time you check its status. Consent lasts 90 days. Run the consent command again in the last 30 days to renew it. Over HTTP: <code>GET</code> and <code>POST /merchant/ens</code>, and <code>POST /merchant/ens/consent</code>, all with <code>Bearer &lt;merchant token&gt;</code>. See <a href="https://github.com/HimanshuM685/h402/blob/main/docs/ens-names.md">the full ENS name guide</a>, including troubleshooting.</p>
            </section>

            <section id="protocol" aria-labelledby="protocol-heading">
              <h2 id="protocol-heading">Protocol reference</h2>
              <dl className="protocol-table">
                <div><dt>Network</dt><dd><code>hedera:testnet</code></dd></div>
                <div><dt>Protocol</dt><dd>x402 v2 · <code>exact</code></dd></div>
                <div><dt>Payment token</dt><dd>Testnet USDC · <code>0.0.429274</code></dd></div>
                <div><dt>Catalog API</dt><dd><code>GET /listings</code> on the market service</dd></div>
              </dl>
            </section>
          </article>
        </div>
      </main>
      <SiteFooter />
    </div>
  );
}
