const market = process.env.MARKET_API_URL || "https://api.h402.007575.xyz";

export type BookInput = {
  step: string;
  endpoint: string;
  amountUsd: number;
  txId?: string | null;
  hashscanUrl?: string | null;
  note?: string;
};

export type JobBook = {
  jobId: string;
  topic: string;
  revenueUsd: number;
  inputCostUsd: number;
  inferenceUsd: number;
  marginUsd: number;
  inputs: BookInput[];
  createdAt?: string;
};

export async function getBooks(limit = 10): Promise<JobBook[] | null> {
  try {
    const r = await fetch(`${market.replace(/\/+$/, "")}/books?limit=${limit}`, {
      next: { revalidate: 30 }, redirect: "error", signal: AbortSignal.timeout(5000),
    });
    if (!r.ok) return null;
    const data = await r.json();
    return Array.isArray(data) ? data as JobBook[] : null;
  } catch {
    return null;
  }
}
