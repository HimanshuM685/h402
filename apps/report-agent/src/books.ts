// Per-job P&L for the package agent. Written after each job; readable via GET /books.
import { sql } from "../../../packages/shared/src/db.ts";
import { enqueue, jobSummaryEvent } from "../../../packages/shared/src/events.ts";
import { canonical } from "../../../packages/shared/src/canon.ts";
import { hashscanTx } from "../../../packages/shared/src/pins.ts";

export type InputCost = {
  step: "search" | "fetch" | "browser" | "quote" | "fallback_search" | "extract" | "statement";
  endpoint: string;
  amountUsd: number;
  txId?: string | null;
  hashscanUrl?: string | null;
  serviceId?: string | null;
  note?: string;
};

export type JobBooks = {
  jobId: string;
  paymentKey: string;
  topic: string;
  revenueUsd: number;
  inputs: InputCost[];
  inputCostUsd: number;
  inferenceUsd: number;
  inference: { model: string; promptTokens: number; completionTokens: number; costUsd: number | null } | null;
  marginUsd: number;
  createdAt?: string;
};

export function summarizeBooks(partial: Omit<JobBooks, "inputCostUsd" | "marginUsd" | "inferenceUsd"> & {
  inferenceUsd?: number;
}): JobBooks {
  const inputCostUsd = +partial.inputs.reduce((a, c) => a + c.amountUsd, 0).toFixed(6);
  const inferenceUsd = +(partial.inferenceUsd ?? partial.inference?.costUsd ?? 0).toFixed(6);
  return {
    ...partial,
    inputCostUsd,
    inferenceUsd,
    marginUsd: +(partial.revenueUsd - inputCostUsd - inferenceUsd).toFixed(6),
  };
}

export function costFromReceipt(step: InputCost["step"], endpoint: string, bought: {
  receipt?: { amountUsd?: number; transactionId?: string; hashscanUrl?: string; listingId?: string } | null;
  transactionId?: string;
}, note?: string): InputCost {
  const amountUsd = Number(bought.receipt?.amountUsd ?? 0);
  const txId = bought.receipt?.transactionId ?? bought.transactionId ?? null;
  return {
    step, endpoint, amountUsd,
    txId, hashscanUrl: bought.receipt?.hashscanUrl ?? (txId ? hashscanTx(txId) : null),
    serviceId: bought.receipt?.listingId ?? null, note,
  };
}

/** Persist books on the payment row and optionally queue a compact HCS job.summary. */
export async function saveJobBooks(books: JobBooks, publishHcs = true) {
  await sql`UPDATE report_jobs SET
    job_id = ${books.jobId},
    topic = ${books.topic},
    revenue_usd = ${books.revenueUsd},
    input_cost_usd = ${books.inputCostUsd},
    inference_usd = ${books.inferenceUsd},
    margin_usd = ${books.marginUsd},
    books = ${sql.json(books as any)}
    WHERE payment_key = ${books.paymentKey}`;

  if (!publishHcs) return;
  try {
    const ev = jobSummaryEvent({
      jobId: books.jobId,
      revenueUsd: books.revenueUsd,
      inputCostUsd: books.inputCostUsd,
      inferenceUsd: books.inferenceUsd,
      marginUsd: books.marginUsd,
    });
    if (Buffer.byteLength(canonical(ev)) <= 1024) {
      await sql.begin(tx => enqueue(tx as any, ev));
    }
  } catch (e) {
    console.warn("job.summary HCS enqueue failed:", (e as Error).message);
  }
}

export async function listJobBooks(limit = 20): Promise<JobBooks[]> {
  const rows = await sql`SELECT books, created_at FROM report_jobs
    WHERE books IS NOT NULL ORDER BY created_at DESC LIMIT ${Math.min(50, Math.max(1, limit))}`;
  return rows.map(r => ({ ...(r.books as JobBooks), createdAt: new Date(r.created_at).toISOString() }));
}

export async function getJobBooks(jobId: string): Promise<JobBooks | null> {
  const [row] = await sql`SELECT books, created_at FROM report_jobs WHERE job_id = ${jobId} AND books IS NOT NULL`;
  if (!row) return null;
  return { ...(row.books as JobBooks), createdAt: new Date(row.created_at).toISOString() };
}
