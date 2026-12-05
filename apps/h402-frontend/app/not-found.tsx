import { Header } from "../components/header";
import { ArrowLink, SiteFooter } from "../components/ui";

export default function NotFound() {
  return (
    <div className="directory">
      <Header page="home" />
      <main className="directory-main" id="main">
        <div className="empty-state">
          <h1>Page not found</h1>
          <p>The link may be old, or the endpoint was removed.</p>
          <ArrowLink href="/marketplace">Browse the marketplace</ArrowLink>
        </div>
      </main>
      <SiteFooter />
    </div>
  );
}
