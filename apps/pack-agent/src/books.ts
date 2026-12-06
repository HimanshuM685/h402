// Pack job books in pack_jobs (one row per payment). Public JSON never carries paymentKey.
import { sql } from "../../../packages/shared/src/db.ts";
import type { JobBooks } from "../../report-agent/src/books.ts";
import type { Kind } from "./config.ts";

export type PackBooks = JobBooks & { kind: Kind };
export const publicBooks = ({ paymentKey: _, ...books }: PackBooks, createdAt?: string | Date) =>
  ({ ...books, ...(createdAt && { createdAt: new Date(createdAt).toISOString() }) });

export async function savePackBooks(books: PackBooks) {
  await sql`UPDATE pack_jobs SET job_id = ${books.jobId}, kind = ${books.kind}, topic = ${books.topic},
    revenue_usd = ${books.revenueUsd}, input_cost_usd = ${books.inputCostUsd}, inference_usd = ${books.inferenceUsd},
    margin_usd = ${books.marginUsd}, books = ${sql.json(books as any)}
    WHERE payment_key = ${books.paymentKey}`;
}

export async function listPackBooks(limit = 20) {
  const rows = await sql`SELECT books, created_at FROM pack_jobs WHERE books IS NOT NULL
    ORDER BY created_at DESC LIMIT ${Math.min(50, Math.max(1, limit))}`;
  return rows.map(r => publicBooks(r.books as PackBooks, r.created_at));
}

export async function getPackBooks(jobId: string) {
  const [row] = await sql`SELECT books, created_at FROM pack_jobs WHERE job_id = ${jobId} AND books IS NOT NULL`;
  return row ? publicBooks(row.books as PackBooks, row.created_at) : null;
}
