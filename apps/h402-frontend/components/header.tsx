import Link from "next/link";
import { GitHubIcon } from "./icons";
import { SearchShortcut } from "./search-shortcut";
import { ArrowIcon } from "./icons";

export function Header({ page }: { page: "home" | "marketplace" | "docs" | "agents" }) {
  return (
    <header className="site-header">
      <div className="header-left">
        <Link className="brand" href="/" aria-label="h402 home">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 3 22 20H2z" /></svg>
          <span className="brand-divider" aria-hidden="true">/</span>
          <span className="brand-name">h402</span>
        </Link>
        <nav aria-label="Main navigation">
          <Link href="/marketplace" aria-current={page === "marketplace" ? "page" : undefined}>Marketplace</Link>
          <Link href="/agents" aria-current={page === "agents" ? "page" : undefined}>Agents</Link>
          <Link href="/docs" aria-current={page === "docs" ? "page" : undefined}>Docs</Link>
        </nav>
      </div>
      <div className="header-right">
        <SearchShortcut />
        <Link className="header-cta" href="/docs/mcp">Connect agent<ArrowIcon width="14" height="14" /></Link>
        <a className="icon-button" href="https://github.com/HimanshuM685/h402" aria-label="h402 on GitHub">
          <GitHubIcon width="18" height="18" />
        </a>
      </div>
    </header>
  );
}
