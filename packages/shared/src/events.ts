// HCS event builders. Never include inputs, responses, emails or login details.
import { canonical, sha256 } from "./canon.ts";
import type { Sql, TransactionSql } from "postgres";

export type HcsEvent = Record<string, unknown> & { v: 1; type: string; eventId: string; ts: string };
export const HCS_MAX_ATTEMPTS = 12;

export const listingEvent = (type: "listing.published" | "listing.updated" | "listing.disabled", l: { id: number | string; merchantId: number | string; metadataHash?: string; version: number; source?: "bazaar" }): HcsEvent => ({
  v: 1, type, eventId: sha256(`${type}|${l.id}|${l.version}`), listingId: String(l.id),
  ...(type === "listing.disabled" ? {} : { merchantId: String(l.merchantId), metadataHash: l.metadataHash }),
  version: l.version, ...(l.source ? { source: l.source } : {}), ts: new Date().toISOString(),
});

export const paymentEventId = (txId: string) => sha256(`payment.settled|${txId}`);
export const paymentEvent = (p: { listingId: number | string; txId: string; asset: string; amount: string }): HcsEvent => ({
  v: 1, type: "payment.settled", eventId: paymentEventId(p.txId), listingId: String(p.listingId),
  txId: p.txId, asset: p.asset, amount: p.amount, ts: new Date().toISOString(),
});

export const ledgerEvent = (p: { periodStart: string; periodEnd: string; ledgerHash: string }): HcsEvent => ({
  v: 1, type: "ledger.summary", eventId: sha256(`ledger.summary|${p.ledgerHash}`), ...p, ts: new Date().toISOString(),
});

/** Compact per-job P&L for the package (report) agent. Keep well under the 1 KiB HCS cap. */
export const jobSummaryEvent = (p: {
  jobId: string; revenueUsd: number; inputCostUsd: number; inferenceUsd: number; marginUsd: number;
}): HcsEvent => ({
  v: 1, type: "job.summary", eventId: sha256(`job.summary|${p.jobId}`), ...p, ts: new Date().toISOString(),
});

export const encodeEvent = (e: HcsEvent) => {
  const s = canonical(e);
  if (Buffer.byteLength(s) > 1024) throw new Error(`HCS event too large: ${Buffer.byteLength(s)} bytes`);
  return s;
};

let enqueued: (() => void) | undefined;
/** Register the in-process publisher (the market's HCS worker); called after every enqueue. */
export const onEnqueue = (fn: () => void) => { enqueued = fn; };

/** Insert into outbox inside the caller's transaction; duplicates collapse on eventId. */
export const enqueue = async (tx: Sql | TransactionSql, e: HcsEvent) => {
  const r = await tx`INSERT INTO outbox (event_id, payload) VALUES (${e.eventId}, ${tx.json(e as any)}) ON CONFLICT DO NOTHING`;
  enqueued?.(); // the worker waits a moment before reading, so the caller's transaction has committed
  return r;
};
