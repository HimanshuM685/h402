"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect } from "react";
import { SearchIcon } from "./icons";

const searchHref = "/marketplace#endpoint-search";

export function SearchShortcut() {
  const pathname = usePathname();
  const router = useRouter();

  useEffect(() => {
    if (pathname === "/marketplace" && window.location.hash === "#endpoint-search") {
      document.getElementById("endpoint-search")?.focus();
    }
    function shortcut(event: KeyboardEvent) {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "k") return;
      event.preventDefault();
      const input = document.getElementById("endpoint-search");
      if (input) input.focus();
      else router.push(searchHref);
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [pathname, router]);

  return (
    <Link href={searchHref} className="header-search" onClick={event => {
      const input = document.getElementById("endpoint-search");
      if (!input) return;
      event.preventDefault();
      input.focus();
    }} aria-label="Search endpoints">
      <SearchIcon width="17" height="17" />
      <span>Search endpoints</span>
      <kbd aria-hidden="true">⌘ K</kbd>
    </Link>
  );
}
