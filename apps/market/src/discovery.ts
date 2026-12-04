import { z } from "zod";
import { FACILITATOR_URL, NETWORK, SCHEME, USDC } from "../../../packages/shared/src/pins.ts";
import { toUsd } from "./catalog.ts";
import { PolicyError } from "./policy.ts";
import { accountPattern } from "./wallet-proof.ts";

const offer = z.object({
  network: z.literal(NETWORK),
  scheme: z.literal(SCHEME),
  asset: z.literal(USDC),
  amount: z.string().regex(/^[1-9]\d{0,18}$/),
  payTo: z.string().regex(accountPattern),
});
const resource = z.object({
  resource: z.url().startsWith("https://"),
  method: z.string().optional(),
  accepts: z.array(z.unknown()),
});
const responseSchema = z.object({
  items: z.array(z.unknown()).optional(),
  resources: z.array(z.unknown()).optional(),
  partialResults: z.boolean().optional(),
});

export async function discoverFacilitatorServices(query: string, limit: number) {
  let data: z.infer<typeof responseSchema>;
  try {
    // Append to the configured base so a path such as /testnet is kept.
    const url = new URL(FACILITATOR_URL.replace(/\/+$/, "") + (query ? "/discovery/search" : "/discovery/resources"));
    url.searchParams.set("network", NETWORK);
    url.searchParams.set("limit", String(limit));
    if (query) url.searchParams.set("query", query);
    const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw new Error("Bazaar returned an error");
    data = responseSchema.parse(await response.json());
  } catch {
    throw new PolicyError("facilitator_unavailable", "Could not load the facilitator’s Bazaar. Search the h4o2 catalog or retry later.");
  }
  const candidates = (data.items ?? data.resources ?? []).flatMap(entry => {
    const item = resource.safeParse(entry);
    if (!item.success) return [];
    return item.data.accepts.flatMap(accepted => {
      const terms = offer.safeParse(accepted);
      if (!terms.success) return [];
      return [{ url: item.data.resource, method: item.data.method, merchantAccount: terms.data.payTo,
        amountAtomic: terms.data.amount, priceUsd: toUsd(terms.data.amount) }];
    });
  }).slice(0, limit);
  return {
    network: NETWORK, candidates, partialResults: data.partialResults ?? false,
    payment: "These facilitator listings are discovery candidates. Use search_services for verified h4o2 listings with a payable service ID.",
  };
}
