// Recent settlements from the hosted facilitator's public log, labelled by who paid.
import { ensNamesForAccounts, resolveEnsNames } from "./ens";

const facilitator = process.env.FACILITATOR_URL || "https://hedera.007575.xyz";
// Built-in supplier, report agent and activation test buyer. OWN_ACCOUNTS adds more (comma list): add QUOTE_ID there.
const builtInAccounts = ["0.0.11734922", "0.0.11734926", "0.0.11734927"];

export type LogRow = { created_at: string; ok: boolean; kind?: string; payer: string; pay_to: string; amount: string; resource: string; tx_hash: string; txUrl: string };
export type Settlement = {
  at: string; endpoint: string; payer: string; payTo: string; label: "ours" | "outside"; amountUsd: number; txUrl: string;
  payerEns?: string | null; payToEns?: string | null; payerAlias?: string | null; payToAlias?: string | null;
};
export type Activity = { settlements: Settlement[]; count: number; revenueOutsideUsd: number; revenueOursUsd: number };

export const ownAccounts = () => new Set([...builtInAccounts, ...(process.env.OWN_ACCOUNTS ?? "").split(",").map(a => a.trim()).filter(Boolean)]);
/** Agents h402 runs itself: the built-in names under the h402 parent, or a payout account in ownAccounts(). */
export const isOurs = (name: string, account?: string | null) =>
  /^(report|supplier|quote)\.h402agents\.eth$/.test(name) || (!!account && ownAccounts().has(account));

/**
 * Successful settlements paid to h402 accounts (the facilitator log is shared with other merchants). Revenue is split
 * by payer, so our own test buys are never counted as outside revenue.
 */
export function summarize(rows: LogRow[], own: Set<string>): Activity {
  const settlements = rows
    .filter(r => r.ok && (r.kind ?? "settle") === "settle" && own.has(r.pay_to) && /^\d{1,19}$/.test(r.amount))
    .map(r => {
      let endpoint = r.resource;
      try { const u = new URL(r.resource); endpoint = u.host.split(".")[0] + u.pathname; } catch { /* keep raw */ }
      return {
        at: r.created_at, endpoint, payer: r.payer, payTo: r.pay_to,
        label: own.has(r.payer) ? "ours" as const : "outside" as const,
        amountUsd: Number(r.amount) / 1e6, txUrl: r.txUrl,
      };
    });
  const total = (label: Settlement["label"]) => +settlements.filter(s => s.label === label).reduce((a, s) => a + s.amountUsd, 0).toFixed(6);
  return { settlements, count: settlements.length, revenueOutsideUsd: total("outside"), revenueOursUsd: total("ours") };
}

/** Attach live ENS names (and aliases) for payer / payee via the market /ens API. Failures leave the short account. */
export async function withEnsNames(activity: Activity): Promise<Activity> {
  const accounts = activity.settlements.flatMap(s => [s.payer, s.payTo]);
  const byAccount = await ensNamesForAccounts(accounts);
  const byName = await resolveEnsNames([...byAccount.values()]);
  return {
    ...activity,
    settlements: activity.settlements.map(s => {
      const payerEns = byAccount.get(s.payer) ?? null;
      const payToEns = byAccount.get(s.payTo) ?? null;
      return {
        ...s,
        payerEns, payToEns,
        payerAlias: payerEns ? byName.get(payerEns)?.alias ?? null : null,
        payToAlias: payToEns ? byName.get(payToEns)?.alias ?? null : null,
      };
    }),
  };
}

export async function getActivity(limit = 20): Promise<Activity | null> {
  try {
    const url = `${facilitator.replace(/\/+$/, "")}/api/logs?network=testnet&limit=${limit}`;
    const response = await fetch(url, { next: { revalidate: 30 }, redirect: "error", signal: AbortSignal.timeout(5000) });
    if (!response.ok) return null;
    const data = await response.json() as { rows?: LogRow[] };
    if (!Array.isArray(data.rows)) return null;
    return withEnsNames(summarize(data.rows, ownAccounts()));
  } catch {
    return null;
  }
}
