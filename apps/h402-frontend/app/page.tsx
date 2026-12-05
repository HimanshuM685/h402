import Link from "next/link";
import { Header } from "../components/header";
import { Prism } from "../components/prism";
import { AuditTrail } from "../components/audit-trail";
import { getAudit } from "../lib/audit";
import { QuickStart } from "../components/quick-start";

export default async function Home() {
  const audit = await getAudit();
  return (
    <>
    <div className="hero">
      <Prism />
      <Header page="home" />
      <main className="hero-main" id="main">
        <div className="hero-copy">
          <p className="network-label rise"><span />Hedera testnet</p>
          <h1 className="wordmark rise">h402</h1>
          <p className="hero-lede rise">The marketplace for<br />paid APIs on Hedera.</p>
          <p className="hero-description rise">Discover x402 endpoints, see what they cost, and find the merchant wallet behind each one.</p>
          <div className="hero-actions rise">
            <Link className="button button-primary" href="/marketplace">Explore marketplace</Link>
            <Link className="button button-quiet" href="/docs">How it works</Link>
          </div>
          <AuditTrail audit={audit} />
        </div>
      </main>
      <footer className="hero-footer">
        <span>x402 payments on Hedera</span>
        <span>x402 v2 <i /> USDC</span>
      </footer>
    </div>
    <div className="home-quick-start"><QuickStart /></div>
    </>
  );
}
