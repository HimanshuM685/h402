// Public P&L for a listed payout wallet (ENS agent pages). Settled x402 in and out from the facilitator log only;
// never the signed-in /agent/earnings path (wallet_identities, counterparties, agent_costs stay operator data).
import type express from "express";
import { normalize } from "viem/ens";
import type { JobBooks } from "../../report-agent/src/books.ts";
import { sql } from "../../../packages/shared/src/db.ts";
import { looksLikeEnsName, resolveAgentCached } from "../../../packages/shared/src/ens.ts";
import { publicCors } from "../../../packages/shared/src/headers.ts";
import { ourAccounts } from "../../../packages/shared/src/usdc-moves.ts";
import { perIp } from "./limit.ts";
import { PUBLIC_EARNINGS_DAYS, publicWalletEarnings } from "./public-earnings.ts";

export const ensNameParam = (v: unknown) => {
  const name = typeof v === "string" ? v.trim().toLowerCase() : "";
  if (!looksLikeEnsName(name) || name.length > 255) throw Object.assign(new Error("name must be an ENS name such as agent.example.eth"), { status: 400 });
  try { return normalize(name); } catch { throw Object.assign(new Error("name is not a valid ENS name"), { status: 400 }); }
};

type BookRow = { books: JobBooks; created_at: string | Date };
export type PublicEarningsDeps = {
  isListed(account: string): Promise<boolean>;
  resolveName(name: string): Promise<string | null>;
  earnings: typeof publicWalletEarnings;
  jobBooks(): Promise<BookRow[]>;
};

const liveDeps: PublicEarningsDeps = {
  isListed: async account => (await sql`SELECT 1 FROM listings WHERE pay_to = ${account} AND status = 'active'
    UNION ALL SELECT 1 FROM ens_names WHERE pay_to = ${account} AND status <> 'retired' LIMIT 1`).length > 0,
  resolveName: async name => {
    const [hint] = await sql`SELECT agent_id FROM ens_names WHERE name = ${name}`;
    return (await resolveAgentCached(name, { agentId: hint?.agent_id ?? null })).accountId ?? null;
  },
  earnings: publicWalletEarnings,
  jobBooks: () => sql<BookRow[]>`SELECT books, created_at FROM report_jobs WHERE books IS NOT NULL ORDER BY created_at DESC LIMIT 200`,
};

export function agentLabel(account: string) {
  const e = process.env;
  return account === e.REPORT_ID ? "report" as const : account === e.SUPPLIER_ID ? "supplier" as const
    : account === e.QUOTE_ID ? "quote" as const : account === e.OPERATOR_ID ? "facilitator" as const : null;
}

const r6 = (n: number) => +n.toFixed(6);
const num = (n: unknown) => Number.isFinite(Number(n)) ? Number(n) : 0;

/** Report agent's published job books, summed. Picks fields explicitly: paymentKey never leaves. */
export function summarizeJobBooks(rows: BookRow[]) {
  let revenueUsd = 0, dataUsd = 0, quoteUsd = 0, inferenceUsd = 0;
  for (const { books: b } of rows) {
    revenueUsd += num(b.revenueUsd);
    inferenceUsd += num(b.inferenceUsd ?? b.inference?.costUsd);
    for (const input of b.inputs ?? []) {
      if (input.step === "quote") quoteUsd += num(input.amountUsd);
      else dataUsd += num(input.amountUsd);
    }
  }
  return {
    jobs: rows.length,
    revenueUsd: r6(revenueUsd),
    costs: { dataUsd: r6(dataUsd), quoteUsd: r6(quoteUsd), inferenceUsd: r6(inferenceUsd) },
    marginUsd: r6(revenueUsd - dataUsd - quoteUsd - inferenceUsd),
    recent: rows.slice(0, 10).map(({ books: b, created_at }) => ({
      jobId: String(b.jobId), topic: String(b.topic ?? ""),
      revenueUsd: num(b.revenueUsd), inputCostUsd: num(b.inputCostUsd), inferenceUsd: num(b.inferenceUsd), marginUsd: num(b.marginUsd),
      createdAt: new Date(created_at).toISOString(),
      hashscanUrls: (b.inputs ?? []).flatMap(i => typeof i.hashscanUrl === "string" && i.hashscanUrl ? [i.hashscanUrl] : []),
    })),
  };
}

export function mountPublicEarnings(app: express.Express, deps: PublicEarningsDeps = liveDeps) {
  app.get("/public-earnings", publicCors, perIp(20, 60_000), async (req, res) => {
    try {
      let account: string | null;
      if (typeof req.query.account === "string") {
        account = req.query.account;
        if (!/^0\.0\.\d{1,12}$/.test(account)) return void res.status(400).json({ error: "account must be 0.0.x" });
      } else if (req.query.name !== undefined) {
        account = await deps.resolveName(ensNameParam(req.query.name));
      } else return void res.status(400).json({ error: "account or name required" });
      if (!account || !(ourAccounts().includes(account) || await deps.isListed(account))) return void res.sendStatus(404);

      const label = agentLabel(account);
      let wallet;
      try { wallet = await deps.earnings(account); } catch {
        console.warn("Public agent earnings are unavailable from the facilitator.");
        return void res.sendStatus(503);
      }
      const books = label === "report" ? summarizeJobBooks(await deps.jobBooks()) : undefined;
      res.set("Cache-Control", "public, max-age=15");
      res.json({ days: PUBLIC_EARNINGS_DAYS, ...wallet, ours: ourAccounts().includes(account), label, ...(books && { books }) });
    } catch (e) {
      const status = (e as { status?: number }).status;
      if (status === 400) return void res.status(400).json({ error: (e as Error).message });
      console.error("GET /public-earnings failed:", e);
      res.status(500).json({ error: "h402 could not complete the request. Try again." });
    }
  });
}
