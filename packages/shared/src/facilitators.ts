// Fee payers of the facilitators we trust (from their /supported). Used by the signer policy, the
// activation test purchase and the ledger. A failed fetch never drops a facilitator's last good fee payers.
import { FACILITATOR_URL } from "./pins.ts";

const TTL_MS = 600_000;
const RETRY_MS = 60_000; // after a failed fetch, try again sooner
let cache: { until: number; set: Set<string>; complete: boolean } | undefined;
const lastGood = new Map<string, string[]>(); // per facilitator URL
let lastComplete = false;

/** True when the last knownFeePayers() reached every facilitator (or had a last good answer for each). */
export const feePayersComplete = () => lastComplete;

export async function knownFeePayers(): Promise<Set<string>> {
  if (cache && Date.now() < cache.until) { lastComplete = cache.complete; return cache.set; }
  const urls = [FACILITATOR_URL, ...(process.env.EXTRA_FACILITATOR_URLS ?? "https://facilitator.amnt.io/testnet").split(",").filter(Boolean)];
  const set = new Set<string>((process.env.KNOWN_FEE_PAYERS ?? "").split(",").filter(Boolean));
  let complete = true;
  for (const u of urls) {
    const s: any = await fetch(`${u.replace(/\/+$/, "")}/supported`, { signal: AbortSignal.timeout(10_000) }).then(r => r.json()).catch(() => undefined);
    const payers: string[] = (s?.kinds ?? []).map((k: any) => k.extra?.feePayer).filter(Boolean);
    if (payers.length) lastGood.set(u, payers);
    else complete = false;
    for (const p of lastGood.get(u) ?? []) set.add(p);
  }
  lastComplete = urls.every(u => lastGood.has(u));
  if (set.size) cache = { until: Date.now() + (complete ? TTL_MS : RETRY_MS), set, complete: lastComplete };
  return set;
}
