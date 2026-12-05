import Link from "next/link";
import type { ReactNode } from "react";
import { ArrowIcon, ExternalIcon, SparkIcon } from "./icons";

/** Text action in the facilitator style: label plus an arrow, no button chrome. */
export function ArrowLink({ href, children, external, className }: { href: string; children: ReactNode; external?: boolean; className?: string }) {
  const cls = ["arrow-link", className].filter(Boolean).join(" ");
  const icon = external ? <ExternalIcon width="14" height="14" /> : <ArrowIcon width="14" height="14" />;
  if (external || /^https?:/.test(href)) {
    return <a className={cls} href={href} {...(external ? { target: "_blank", rel: "noreferrer" } : {})}>{children}{icon}</a>;
  }
  return <Link className={cls} href={href}>{children}{icon}</Link>;
}

export function PageIntro({ label, title, children, actions }: { label: string; title: ReactNode; children?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="page-intro">
      <div>
        <p className="page-label"><SparkIcon width="12" height="12" />{label}</p>
        <h1>{title}</h1>
        {children && <p className="page-description">{children}</p>}
      </div>
      {actions && <div className="page-actions">{actions}</div>}
    </div>
  );
}

export function SiteFooter() {
  return (
    <footer className="site-footer">
      <div>
        <Link href="/" className="footer-brand">h402</Link>
        <span>Paid APIs on Hedera. Buyers pay merchants directly in USDC through x402.</span>
      </div>
      <nav aria-label="Footer">
        <Link href="/marketplace">Marketplace</Link>
        <Link href="/agents">Agents</Link>
        <Link href="/docs">Docs</Link>
        <Link href="/docs/mcp">Connect agent</Link>
        <a href="https://hedera.007575.xyz">Facilitator</a>
        <a href="https://hedera.007575.xyz/bazaar">Bazaar</a>
        <a href="https://github.com/HimanshuM685/h402">GitHub</a>
      </nav>
    </footer>
  );
}
