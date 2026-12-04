// Fee payers of the facilitators we trust (from their /supported). Used by the signer policy, the
// activation test purchase and the ledger. An empty or failed fetch never replaces a good cached set.
import { FACILITATOR_URL } from "./pins.ts";

let cache: { at: number; set: Set<string> } | undefined;

export async function knownFeePayers(): Promise<Set<string>> {
  if (cache && Date.now() - cache.at < 600_000) return cache.set;
  const urls = [FACILITATOR_URL, ...(process.env.EXTRA_FACILITATOR_URLS ?? "https://facilitator.amnt.io/testnet").split(",").filter(Boolean)];
  const set = new Set<string>((process.env.KNOWN_FEE_PAYERS ?? "").split(",").filter(Boolean));
  for (const u of urls) {
    const s: any = await fetch(`${u}/supported`, { signal: AbortSignal.timeout(10_000) }).then(r => r.json()).catch(() => undefined);
    for (const k of s?.kinds ?? []) if (k.extra?.feePayer) set.add(k.extra.feePayer);
  }
  if (set.size) cache = { at: Date.now(), set };
  else if (cache) return cache.set; // facilitator blip: keep last good set, retry next call
  return set;
}
