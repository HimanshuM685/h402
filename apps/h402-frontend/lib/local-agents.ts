import type { Listing } from "./catalog";

export type LocalAgent = { name: string; listings: Listing[] };
export type PublicWalletEarnings = {
  account: string;
  partial: boolean;
  salesUsd: number;
  supplierUsd: number;
  testSalesUsd: number;
  x402PnlUsd: number | null;
  sold: number;
  bought: number;
  series: { day: string; pnlUsd: number }[];
  rows: { kind: "sale" | "supplier"; amountUsd: number; at: number; hashscanUrl: string; test: boolean }[];
};
export type PublicEarnings = { days: number; wallets: PublicWalletEarnings[]; unavailableAccounts: string[] };

export async function getLocalAgentData<T>(id: string, resource: "" | "/earnings" = ""): Promise<T | null | "unavailable"> {
  try {
    const url = new URL(`/local-agents/${encodeURIComponent(id)}${resource}`, process.env.MARKET_API_URL || "https://api.h402.007575.xyz");
    const response = await fetch(url, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(resource ? 12_000 : 5_000) });
    if (response.status === 404) return null;
    return response.ok ? await response.json() as T : "unavailable";
  } catch { return "unavailable"; }
}
