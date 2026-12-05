import { randomBytes } from "node:crypto";
import { z } from "zod";
import { sql } from "../../../packages/shared/src/db.ts";
import { canonical, sha256 } from "../../../packages/shared/src/canon.ts";
import { enqueue, listingEvent } from "../../../packages/shared/src/events.ts";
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

// Bazaar import: every Hedera testnet USDC endpoint in the facilitator's Bazaar becomes an active, payable listing
// (source 'bazaar'). Purchases still pass checkQuote (live payTo/price must match), owner approval and budget.
// Refreshed lazily from catalog reads (refreshBazaar), so there is no cron.
const page = z.object({ items: z.array(z.unknown()), pagination: z.object({ total: z.number().int().nonnegative() }) });
const methods = ["GET", "POST", "PUT", "PATCH", "DELETE"];
const MAX_ITEMS = 500;
const MAX_SCHEMA_BYTES = 16_384;

type Imported = { url: string; origin: string; method: string; name: string | null; description: string;
  amount: string; payTo: string; inputSchema: unknown; outputExample: unknown };

function parseItem(entry: any): Imported | undefined {
  const item = resource.safeParse(entry);
  if (!item.success) return;
  const bazaar = entry?.extensions?.bazaar;
  const method = String(item.data.method ?? bazaar?.info?.input?.method ?? "").toUpperCase();
  if (!methods.includes(method)) return;
  const terms = item.data.accepts.map(a => offer.safeParse(a)).find(t => t.success)?.data;
  if (!terms) return;
  const props = bazaar?.schema?.properties?.input?.properties ?? {};
  const inputSchema = props.body ?? props.queryParams ?? {};
  if (typeof inputSchema !== "object" || JSON.stringify(inputSchema).length > MAX_SCHEMA_BYTES) return;
  const name = typeof entry.serviceName === "string" ? entry.serviceName.trim().slice(0, 120) || null : null;
  return { url: item.data.resource, origin: new URL(item.data.resource).origin, method, name,
    description: typeof entry.description === "string" ? entry.description.slice(0, 2000) : "",
    amount: terms.amount, payTo: terms.payTo, inputSchema, outputExample: bazaar?.info?.output?.example ?? null };
}

async function fetchBazaar() {
  const items: Imported[] = [];
  for (let offset = 0; offset < MAX_ITEMS;) {
    const url = new URL(FACILITATOR_URL.replace(/\/+$/, "") + "/discovery/resources");
    url.searchParams.set("network", NETWORK);
    url.searchParams.set("limit", "100");
    url.searchParams.set("offset", String(offset));
    const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw new Error(`Bazaar HTTP ${response.status}`);
    const data = page.parse(await response.json());
    items.push(...data.items.flatMap(e => parseItem(e) ?? []));
    offset += data.items.length;
    if (offset >= data.pagination.total || !data.items.length) break;
  }
  return items;
}

export async function syncBazaar() {
  const items = await fetchBazaar();
  for (const i of items) {
    const metadata = { method: i.method, url: i.url, description: i.description, amount: i.amount, asset: USDC,
      network: NETWORK, payTo: i.payTo, inputSchema: i.inputSchema, outputExample: i.outputExample };
    const metadataHash = sha256(canonical(i.name ? { ...metadata, name: i.name } : metadata));
    await sql.begin(async tx => {
      const [m] = await tx`INSERT INTO merchants (name, base_url, owner_label, challenge, token_hash)
        VALUES (${i.name ?? new URL(i.origin).hostname}, ${i.origin}, 'outside', ${randomBytes(16).toString("hex")}, ${"bazaar:" + i.origin})
        ON CONFLICT (token_hash) DO UPDATE SET base_url = EXCLUDED.base_url RETURNING id`; // 'bazaar:…' never equals a sha256, so no one can log in as it
      const [l] = await tx`INSERT INTO listings (merchant_id, method, url, description, price_atomic, pay_to, display_name,
          input_schema, output_example, metadata_hash, version, status, source)
        VALUES (${m.id}, ${i.method}, ${i.url}, ${i.description}, ${i.amount}, ${i.payTo}, ${i.name},
          ${tx.json(i.inputSchema as any)}, ${tx.json(i.outputExample as any)}, ${metadataHash}, 1, 'active', 'bazaar')
        ON CONFLICT (url) DO UPDATE SET merchant_id = EXCLUDED.merchant_id, method = EXCLUDED.method, description = EXCLUDED.description,
          price_atomic = EXCLUDED.price_atomic, pay_to = EXCLUDED.pay_to, display_name = EXCLUDED.display_name,
          input_schema = EXCLUDED.input_schema, output_example = EXCLUDED.output_example, metadata_hash = EXCLUDED.metadata_hash,
          status = 'active', version = listings.version + 1, updated_at = now()
        WHERE listings.source = 'bazaar' AND (listings.metadata_hash IS DISTINCT FROM EXCLUDED.metadata_hash OR listings.status <> 'active')
        RETURNING id, merchant_id, version`;
      if (l) await enqueue(tx as any, listingEvent(l.version === 1 ? "listing.published" : "listing.updated",
        { id: l.id, merchantId: l.merchant_id, metadataHash, version: l.version }));
    });
  }
  // Complete fetch: retire imported listings that left the Bazaar.
  const gone = await sql`UPDATE listings SET status = 'disabled', version = version + 1, updated_at = now()
    WHERE source = 'bazaar' AND status = 'active' AND NOT (url = ANY(${items.map(i => i.url)})) RETURNING id, merchant_id, version`;
  for (const l of gone) await sql.begin(tx => enqueue(tx as any, listingEvent("listing.disabled", { id: l.id, merchantId: l.merchant_id, version: l.version })));
  return { imported: items.length, disabled: gone.length };
}

const TTL = () => Number(process.env.BAZAAR_SYNC_SECONDS ?? 60) * 1000;
let lastAttempt = 0, synced = false;
let running: Promise<void> | undefined;

/** Call on catalog reads. Refreshes at most once per TTL; only the very first read waits for it. */
export function refreshBazaar(): Promise<void> | undefined {
  if (Date.now() - lastAttempt < TTL()) return;
  lastAttempt = Date.now();
  running ??= syncBazaar().then(() => { synced = true; }, e => { console.warn("bazaar sync:", (e as Error).message); })
    .finally(() => { running = undefined; });
  return synced ? undefined : running;
}
