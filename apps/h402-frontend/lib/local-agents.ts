import type { Listing } from "./catalog";
import { marketApiUrl } from "./market";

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
    const url = new URL(`/local-agents/${encodeURIComponent(id)}${resource}`, marketApiUrl);
    const response = await fetch(url, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(resource ? 12_000 : 5_000) });
    if (response.status === 404) return null;
    return response.ok ? await response.json() as T : "unavailable";
  } catch { return "unavailable"; }
}

export type PublicAgentEarnings = PublicWalletEarnings & {
  days: number;
  ours: boolean;
  label: "report" | "supplier" | "quote" | "facilitator" | null;
  books?: {
    jobs: number;
    revenueUsd: number;
    costs: { dataUsd: number; quoteUsd: number; inferenceUsd: number };
    marginUsd: number;
    recent: { jobId: string; topic: string; revenueUsd: number; inputCostUsd: number; inferenceUsd: number; marginUsd: number; createdAt: string; hashscanUrls: string[] }[];
  };
};

/** Public P&L of a listed payout wallet (GET /public-earnings). null: not a wallet h402 lists. */
export async function getPublicEarnings(account: string): Promise<PublicAgentEarnings | null | "unavailable"> {
  try {
    const url = new URL("/public-earnings", marketApiUrl);
    url.searchParams.set("account", account);
    const response = await fetch(url, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(12_000) });
    if (response.status === 404) return null;
    return response.ok ? await response.json() as PublicAgentEarnings : "unavailable";
  } catch { return "unavailable"; }
}
