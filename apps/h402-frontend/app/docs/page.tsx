import type { Metadata } from "next";
import Link from "next/link";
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
  ["protocol", "Protocol reference"],
];

const quoteExample = `curl -i -X POST "$ENDPOINT_URL" \\
  -H 'Content-Type: application/json' \\
  -d '{}'`;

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
        <div className="directory-intro">
          <div>
            <p className="network-label"><span />Hedera testnet</p>
            <h1>Docs</h1>
            <p className="directory-description">Find paid APIs, understand their quotes, and list an endpoint on h402.</p>
          </div>
          <div className="docs-intro-actions">
            <Link className="button button-secondary" href="/marketplace">Open marketplace</Link>
            <Link className="button button-secondary" href="/docs/mcp">MCP quickstart</Link>
          </div>
        </div>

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
              <p>Connect h402 to Cursor, Claude Code, or Codex. Your agent can find APIs, read the Hedera x402 docs, and pay for approved calls with testnet USDC.</p>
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
                <li>Use the current merchant registration flow to add the route and serve the ownership challenge at <code>/.well-known/market-challenge</code>.</li>
                <li>Verify the listing. The market checks the quote and completes a test purchase before making the route public. Re-submit and verify again when the listing metadata changes.</li>
              </ol>
              <CodeExample name="Merchant route configuration" code={listingExample} />
              <p>Use the repository’s CLI to activate routes for h402 MCP payments. <a href="https://github.com/HimanshuM685/h402#setup">View CLI setup on GitHub</a></p>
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
      <footer className="directory-footer"><Link href="/">h402</Link><span>x402 payments on Hedera</span></footer>
    </div>
  );
}
