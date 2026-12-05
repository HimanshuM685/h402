import { randomBytes } from "node:crypto";
import { z } from "zod";
import { sql } from "../../../packages/shared/src/db.ts";
import { enqueue, listingEvent } from "../../../packages/shared/src/events.ts";
import { canonical, sha256 } from "../../../packages/shared/src/canon.ts";
import { FACILITATOR_URL, NETWORK, SCHEME, USDC } from "../../../packages/shared/src/pins.ts";
import { Ajv } from "ajv";
import { bazaarOf } from "../../../packages/shared/src/x402buy.ts";
import { LISTING_METHODS, listingMetadataHash, toUsd } from "./catalog.ts";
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
    payment: "These facilitator listings are discovery candidates. Use search_services for payable h4o2 listings (verified=true were test-bought by h4o2; Bazaar imports show verified=false).",
  };
}

// Bazaar import: every Hedera testnet USDC endpoint in the facilitator's Bazaar becomes an active, payable listing
// (source 'bazaar', verified=false: no h402 test purchase). Purchases still pass checkQuote (live payTo/price must
// match the listing) and the budget; wallet-owner agents also need an approval for the exact listing version.
// Refreshed by traffic (refreshBazaar, never blocks a request), so there is no cron.
const page = z.object({
  items: z.array(z.unknown()),
  pagination: z.object({ total: z.number().int().nonnegative() }),
  partialResults: z.boolean().optional(),
});
const MAX_ITEMS = 500;
const MAX_JSON_BYTES = 16_384;
const MAX_ATOMIC = 2n ** 63n - 1n;                      // listings.price_atomic is bigint
const RETIRE_AFTER_MS = 10 * 60_000;                    // a listing must be missing this long before it is disabled
const schemaCheck = new Ajv({ strict: false });

type Imported = { url: string; origin: string; method: string; name: string | null; description: string;
  amount: string; payTo: string; inputSchema: Record<string, unknown>; outputExample: unknown };

// Public hosts only: the market server itself sends the request (quote fetch) for every purchase.
// ponytail: hostname check only; a public name that resolves to a private IP still passes. Add a resolve-and-check if that matters.
function publicHttpsUrl(raw: string) {
  const u = URL.parse(raw);
  if (!u || u.protocol !== "https:" || u.username || u.password) return;
  const host = u.hostname.toLowerCase();
  if (!host.includes(".") || host.startsWith("[") || /^\d+(\.\d+){3}$/.test(host)) return; // single-label, IPv6, IPv4 literals
  if (/(^|\.)(localhost|local|internal|lan|home|arpa)$/.test(host)) return;
  return u.href;
}

const plainText = (v: unknown, max: number) => typeof v === "string" ? v.replace(/\u0000/g, "").trim().slice(0, max) : "";
const jsonFits = (v: unknown) => { const t = JSON.stringify(v ?? null); return t.length <= MAX_JSON_BYTES && !t.includes("\\u0000"); };

export function parseBazaarItem(entry: any): Imported | undefined {
  const item = resource.safeParse(entry);
  if (!item.success) return;
  const url = publicHttpsUrl(item.data.resource);
  if (!url) return;
  const b = bazaarOf(entry);
  const method = String(item.data.method ?? b?.method ?? "").toUpperCase();
  if (!LISTING_METHODS.includes(method)) return;
  const terms = item.data.accepts.map(a => offer.safeParse(a)).find(t => t.success && BigInt(t.data.amount) <= MAX_ATOMIC)?.data;
  if (!terms) return;
  const inputSchema = b?.inputSchema ?? {};
  if (!inputSchema || typeof inputSchema !== "object" || Array.isArray(inputSchema) || !jsonFits(inputSchema)) return;
  try { const { $id: _i, $schema: _s, ...rest } = inputSchema; schemaCheck.compile(rest); } catch { return; } // signer must be able to validate input
  return { url, origin: new URL(url).origin, method, name: plainText(entry.serviceName, 120) || null,
    description: plainText(entry.description, 2000), amount: terms.amount, payTo: terms.payTo, inputSchema,
    outputExample: jsonFits(b?.outputExample) ? b?.outputExample ?? null : null };
}

/** All pages. `complete` is true only when every advertised item was read; only then may anything be retired. */
async function fetchBazaar() {
  const byUrl = new Map<string, Imported>();
  let offset = 0, total = 0, partial = false;
  do {
    const url = new URL(FACILITATOR_URL.replace(/\/+$/, "") + "/discovery/resources");
    url.searchParams.set("network", NETWORK);
    url.searchParams.set("limit", "100");
    url.searchParams.set("offset", String(offset));
    const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw new Error(`Bazaar HTTP ${response.status}`);
    const data = page.parse(await response.json());
    total = data.pagination.total;
    partial ||= !!data.partialResults;
    for (const e of data.items) {
      const i = parseBazaarItem(e);
      if (i && !byUrl.has(i.url)) byUrl.set(i.url, i); // listings.url is unique: first entry per URL wins
    }
    if (!data.items.length) break;
    offset += data.items.length;
  } while (offset < total && offset < MAX_ITEMS);
  return { items: [...byUrl.values()], complete: !partial && offset >= total && total > 0 };
}

// Neon bills compute while the database is awake: an unchanged Bazaar costs only the HTTP fetch, no query.
const FULL_SYNC_EVERY_MS = 6 * 3_600_000; // still re-check the DB now and then (retries entries a DB error skipped)
let lastFingerprint = "", lastDbSync = 0, pendingRetire = false;
const missingSince = new Map<string, number>(); // imported URL -> first complete read that lacked it

export async function syncBazaar({ retireAfterMs = RETIRE_AFTER_MS } = {}) {
  const { items, complete } = await fetchBazaar();
  const fingerprint = sha256(canonical({ items, complete } as any));
  if (fingerprint === lastFingerprint && !pendingRetire && Date.now() - lastDbSync < FULL_SYNC_EVERY_MS) {
    return { seen: items.length, changed: 0, failed: 0, disabled: 0, complete, skipped: true };
  }
  const urls = items.map(i => i.url);
  const existing = new Map((await sql`SELECT url, source, status, metadata_hash FROM listings WHERE url = ANY(${urls})`)
    .map(r => [r.url, r]));
  let changed = 0, failed = 0;
  for (const i of items) {
    const metadataHash = listingMetadataHash({ method: i.method, url: i.url, description: i.description, amount: i.amount,
      asset: USDC, network: NETWORK, payTo: i.payTo, inputSchema: i.inputSchema, outputExample: i.outputExample }, i.name);
    const row = existing.get(i.url);
    if (row && (row.source !== "bazaar" || (row.status === "active" && row.metadata_hash === metadataHash))) continue; // h402 rows win; unchanged
    try {
      await sql.begin(async tx => {
        await tx`INSERT INTO merchants (name, base_url, owner_label, challenge, token_hash)
          VALUES (${new URL(i.origin).hostname}, ${i.origin}, 'outside', ${randomBytes(16).toString("hex")}, ${"bazaar:" + i.origin})
          ON CONFLICT (token_hash) DO NOTHING`; // 'bazaar:…' never equals a sha256, so no one can log in as it
        const [m] = await tx`SELECT id FROM merchants WHERE token_hash = ${"bazaar:" + i.origin}`;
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
          { id: l.id, merchantId: l.merchant_id, metadataHash, version: l.version, source: "bazaar" }));
      });
      changed++;
    } catch (e) { failed++; console.warn(`bazaar sync: skipped ${i.url}: ${(e as Error).message}`); } // one bad entry never blocks the rest
  }
  // Retire only after a complete read, and only listings missing for a while (a facilitator restart or blip retires nothing).
  let disabled = 0;
  if (complete) {
    const missing = (await sql`SELECT url FROM listings WHERE source = 'bazaar' AND status = 'active' AND NOT (url = ANY(${urls}))`).map(r => r.url as string);
    for (const url of missingSince.keys()) if (!missing.includes(url)) missingSince.delete(url);
    for (const url of missing) if (!missingSince.has(url)) missingSince.set(url, Date.now());
    const due = missing.filter(url => Date.now() - missingSince.get(url)! >= retireAfterMs);
    if (due.length) disabled = await sql.begin(async tx => {
      const gone = await tx`UPDATE listings SET status = 'disabled', version = version + 1, updated_at = now()
        WHERE source = 'bazaar' AND status = 'active' AND url = ANY(${due}) RETURNING id, merchant_id, version`;
      for (const l of gone) await enqueue(tx as any, listingEvent("listing.disabled", { id: l.id, merchantId: l.merchant_id, version: l.version, source: "bazaar" }));
      return gone.length;
    });
    for (const url of due) missingSince.delete(url);
    pendingRetire = missingSince.size > 0; // keep checking the DB until those are retired or come back
  }
  lastFingerprint = fingerprint;
  lastDbSync = Date.now();
  return { seen: items.length, changed, failed, disabled, complete, skipped: false };
}

const TTL = () => { const s = Number(process.env.BAZAAR_SYNC_SECONDS); return (s > 0 ? s : 60) * 1000; };
let lastAttempt = 0;
let running: Promise<unknown> | undefined;

/** Call on any request (and once at boot). Starts a background sync at most once per TTL; never blocks the caller. */
export function refreshBazaar() {
  if (running || Date.now() - lastAttempt < TTL()) return;
  lastAttempt = Date.now();
  running = syncBazaar().catch(e => console.warn("bazaar sync:", (e as Error).message)).finally(() => { running = undefined; });
}
