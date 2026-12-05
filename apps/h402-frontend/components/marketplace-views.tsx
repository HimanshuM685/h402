import Link from "next/link";

export function MarketplaceViews({ active, counts }: {
  active: "endpoints" | "merchants" | "agents";
  counts?: Partial<Record<"endpoints" | "merchants" | "agents", number>>;
}) {
  const views = [
    { id: "endpoints", label: "Endpoints", href: "/marketplace" },
    { id: "merchants", label: "Merchants", href: "/marketplace?view=merchants" },
    { id: "agents", label: "Agents", href: "/marketplace/agents" },
  ] as const;
  return <nav className="catalog-views" aria-label="Directory view" data-view={active}>
    {views.map(({ id, label, href }) => <Link key={id} href={href} aria-current={id === active ? "page" : undefined}>
      {label} {counts?.[id] !== undefined && <span aria-hidden="true">{counts[id].toLocaleString("en-US")}</span>}
    </Link>)}
  </nav>;
}
