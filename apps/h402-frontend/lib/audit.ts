export type Audit = { topicId: string | null; hashscanTopicUrl: string | null; lastSequence: number | null; lastVerifiedAt: string | null };

/** The market's public HCS audit trail. Null when the market is unreachable. */
export async function getAudit(): Promise<Audit | null> {
  try {
    const url = new URL("/audit", process.env.MARKET_API_URL ?? "http://127.0.0.1:4000");
    const response = await fetch(url, { next: { revalidate: 60 }, signal: AbortSignal.timeout(5000) });
    if (!response.ok) return null;
    const audit = await response.json() as Audit;
    return typeof audit?.topicId === "string" && /^0\.0\.\d{1,19}$/.test(audit.topicId) ? audit : null;
  } catch {
    return null;
  }
}
