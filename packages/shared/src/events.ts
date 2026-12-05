// HCS event builders. Never include inputs, responses, emails or login details.
import { canonical, sha256 } from "./canon.ts";
import type { Sql } from "postgres";

export type HcsEvent = Record<string, unknown> & { v: 1; type: string; eventId: string; ts: string };

export const listingEvent = (type: "listing.published" | "listing.updated" | "listing.disabled", l: { id: number | string; merchantId: number | string; metadataHash?: string; version: number; source?: "bazaar" }): HcsEvent => ({
  v: 1, type, eventId: sha256(`${type}|${l.id}|${l.version}`), listingId: String(l.id),
  ...(type === "listing.disabled" ? {} : { merchantId: String(l.merchantId), metadataHash: l.metadataHash }),
  version: l.version, ...(l.source ? { source: l.source } : {}), ts: new Date().toISOString(),
});

export const paymentEvent = (p: { listingId: number | string; txId: string; asset: string; amount: string }): HcsEvent => ({
  v: 1, type: "payment.settled", eventId: sha256(`payment.settled|${p.txId}`), listingId: String(p.listingId),
  txId: p.txId, asset: p.asset, amount: p.amount, ts: new Date().toISOString(),
});

export const ledgerEvent = (p: { periodStart: string; periodEnd: string; ledgerHash: string }): HcsEvent => ({
  v: 1, type: "ledger.summary", eventId: sha256(`ledger.summary|${p.ledgerHash}`), ...p, ts: new Date().toISOString(),
});

export const encodeEvent = (e: HcsEvent) => {
  const s = canonical(e);
  if (Buffer.byteLength(s) > 1024) throw new Error(`HCS event too large: ${Buffer.byteLength(s)} bytes`);
  return s;
};

/** Insert into outbox inside the caller's transaction; duplicates collapse on eventId. */
export const enqueue = (tx: Sql, e: HcsEvent) =>
  tx`INSERT INTO outbox (event_id, payload) VALUES (${e.eventId}, ${tx.json(e as any)}) ON CONFLICT DO NOTHING`;
