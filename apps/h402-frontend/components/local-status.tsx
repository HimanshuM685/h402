"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import type { Listing } from "../lib/catalog";

export function RefreshAvailability() {
  const router = useRouter();
  useEffect(() => {
    const refresh = () => { if (!document.hidden) router.refresh(); };
    const timer = setInterval(refresh, 15_000);
    document.addEventListener("visibilitychange", refresh);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", refresh); };
  }, [router]);
  return null;
}

type Local = NonNullable<Listing["local"]>;
export function LocalStatus({ local }: { local: Local }) {
  const label = { online: "Online", paused: "Paused", offline: "Offline" }[local.status];
  return <span className="local-status" data-state={local.status}>Local <span>{label}</span></span>;
}

export function MerchantStatus({ states, total }: { states: Local["status"][]; total: number }) {
  if (!states.length) return null;
  const online = states.filter(state => state === "online").length;
  const status = online ? "online" : states.every(state => state === "paused") ? "paused" : "offline";
  const label = states.length === 1 ? { online: "Online", paused: "Paused", offline: "Offline" }[status]
    : `${online} of ${states.length} online`;
  return <span className="local-status" data-state={status}>
    {states.length === total ? "Local endpoint" : "Local endpoints"} <span>{label}</span>
  </span>;
}
