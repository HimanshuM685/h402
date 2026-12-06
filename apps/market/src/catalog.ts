// Catalog: merchants register routes, prove control, and a route goes active only after a settled test purchase (every verify).
import { randomBytes } from "node:crypto";
import { PrivateKey } from "@hiero-ledger/sdk";
import { sql } from "../../../packages/shared/src/db.ts";
import { canonical, sha256 } from "../../../packages/shared/src/canon.ts";
import { enqueue, listingEvent, paymentEvent } from "../../../packages/shared/src/events.ts";
import { NETWORK, PUBLIC_URL, SCHEME, USDC, USDC_DECIMALS } from "../../../packages/shared/src/pins.ts";
import { bazaarOf, buildMemo, delivered, fetchQuote, httpClientFor, sendSigned, signQuote } from "../../../packages/shared/src/x402buy.ts";
import { knownFeePayers } from "../../../packages/shared/src/facilitators.ts";
import { availability, LOCAL_PURCHASE_TIMEOUT_MS } from "./local-status.ts";
import { checkSigned } from "./policy.ts";
import { queueSpawn } from "./ens-agents.ts";
import { merchantText, readCapped } from "./net.ts";

// Outside merchants register freely and are paid by our test buyer, so one test purchase is capped at
// TEST_PURCHASE_MAX_USD (default $1) and all of them together at TEST_PURCHASE_DAILY_CAP_USD (default $2 a day).
// Built-in routes (/report default $0.10) never get less than $0.10.
const BUILT_IN_TEST_PURCHASE_MAX_USD = 0.10;
const builtInOrigins = () => process.env.DOMAIN ? [`https://supplier.${process.env.DOMAIN}`, `https://report.${process.env.DOMAIN}`, `https://quote.${process.env.DOMAIN}`] : [];
const TEST_PURCHASE_MAX = (url: string) => {
  const builtIn = builtInOrigins().includes(new URL(url).origin);
  const outside = Number(process.env.TEST_PURCHASE_MAX_USD ?? 1);
  return toAtomic(builtIn ? Math.max(BUILT_IN_TEST_PURCHASE_MAX_USD, outside) : outside);
};
const MAX_LISTINGS = () => Number(process.env.MAX_LISTINGS_PER_MERCHANT ?? 10);
const fail = (m: string, status = 400) => Object.assign(new Error(m), { status });
export const LISTING_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"];

/** Hash of a listing's public terms; shared by verified activation and Bazaar import so equal terms hash equally. */
export function listingMetadataHash(metadata: { method: string; url: string; description: string; amount: string; asset: string;
  network: string; payTo: string; inputSchema: unknown; outputExample: unknown }, name: string | null) {
  const m = { ...metadata, outputExample: metadata.outputExample ?? null };
  return sha256(canonical(name ? { ...m, name } : m));
}

// The test buyer tags its transfer with the route it test-buys (x402buy.ts buildMemo).
const buyer = (url: string) => httpClientFor(process.env.TESTBUYER_ID!, PrivateKey.fromStringECDSA(process.env.TESTBUYER_KEY!), buildMemo(new URL(url).pathname));

export async function createMerchant(name: string, baseUrl: string) {
  const origin = new URL(baseUrl).origin;
  const challenge = `h402-${randomBytes(16).toString("hex")}`;
  const token = `mt_${randomBytes(24).toString("hex")}`;
  const [m] = await sql`INSERT INTO merchants (name, base_url, challenge, token_hash)
    VALUES (${name}, ${origin}, ${challenge}, ${sha256(token)}) RETURNING id`;
  return { merchantId: Number(m.id), challenge, token, serveAt: `${origin}/.well-known/market-challenge` };
}

export async function merchantByToken(token: string | undefined) {
  if (!token) return undefined;
  const [m] = await sql`SELECT * FROM merchants WHERE token_hash = ${sha256(token)}`;
  return m;
}

/**
 * Add a route, or re-submit one: any change (method, price, schema) or re-enabling goes back to 'pending' and must
 * pass verification again. A pending route held by a merchant that never proved control can be taken over.
 */
export async function addListing(merchant: any, method: string, path: string) {
  const url = new URL(path, merchant.base_url).toString();
  if (new URL(url).origin !== merchant.base_url) throw fail("route must be on the merchant's own origin");
  method = method.toUpperCase();
  if (!LISTING_METHODS.includes(method)) throw fail("unsupported method");
  return sql.begin(async tx => {
    const [{ n }] = await tx`SELECT count(*)::int AS n FROM listings WHERE merchant_id = ${merchant.id}`;
    const [l] = await tx`INSERT INTO listings (merchant_id, method, url)
      SELECT ${merchant.id}, ${method}, ${url}
      WHERE ${n} < ${MAX_LISTINGS()} OR EXISTS (SELECT 1 FROM listings WHERE url = ${url} AND merchant_id = ${merchant.id})
      ON CONFLICT (url) DO UPDATE SET method = EXCLUDED.method, merchant_id = EXCLUDED.merchant_id, status = 'pending', source = 'h402', updated_at = now()
      WHERE listings.status <> 'verifying' AND (listings.merchant_id = ${merchant.id}
        OR (listings.source = 'bazaar' AND ${!!merchant.verified_at})
        OR (listings.status = 'pending' AND (SELECT verified_at FROM merchants WHERE id = listings.merchant_id) IS NULL))
      RETURNING id, status`;
    if (l) return { listingId: Number(l.id), status: l.status };
    if (n >= MAX_LISTINGS()) throw fail(`listing limit ${MAX_LISTINGS()} reached`);
    const [held] = await tx`SELECT source FROM listings WHERE url = ${url}`;
    if (held?.source === "bazaar") throw fail("route is imported from the Bazaar; run POST /merchant/verify first (proves you control the origin), then add it again", 409);
    throw fail("route is listed by another verified merchant, or is being verified", 409);
  });
}

/** Check the challenge, then test-buy each pending listing; activate those that settle. */
export async function verifyMerchant(merchant: any) {
  let served: string[] = [];
  try {
    const res = await fetch(`${merchant.base_url}/.well-known/market-challenge`, { redirect: "error", signal: AbortSignal.timeout(5_000) });
    served = (await readCapped(res)).split(/\r?\n/).map(s => s.trim());
  } catch { /* one generic error below: do not echo fetch details for arbitrary hosts */ }
  if (!served.includes(merchant.challenge)) throw fail("challenge not found at /.well-known/market-challenge");
  await sql`UPDATE merchants SET verified_at = now() WHERE id = ${merchant.id}`;
  // Claim listings so concurrent verify calls never test-buy the same route twice.
  const pending = await sql`UPDATE listings SET status = 'verifying', updated_at = now() WHERE merchant_id = ${merchant.id}
    AND (status = 'pending' OR (status = 'verifying' AND updated_at < now() - interval '5 minutes')) RETURNING *`;
  const results = [];
  for (const l of pending) {
    try { results.push(await activate(l)); }
    catch (e) {
      await sql`UPDATE listings SET status = 'pending', updated_at = now() WHERE id = ${l.id} AND status = 'verifying'`;
      results.push({ listingId: Number(l.id), status: "pending", error: (e as Error).message });
    }
  }
  return results;
}

/**
 * Book one test purchase against the daily caps. Every verify pays again (no "already bought" shortcut: the route,
 * payee or handler may have changed), so the caps bound our spend: a total across outside merchants, and a smaller
 * share per merchant and per payee so one merchant cannot spend the whole budget and block everyone else's verify.
 */
async function reserveTestPurchase(l: { id: string; merchant_id: string }, payTo: string, amount: string): Promise<string> {
  const dailyCap = toAtomic(Number(process.env.TEST_PURCHASE_DAILY_CAP_USD ?? 2));
  const perMerchant = toAtomic(Number(process.env.TEST_PURCHASE_MERCHANT_DAILY_CAP_USD ?? 1));
  return sql.begin(async tx => {
    await tx`SELECT pg_advisory_xact_lock(hashtextextended('h402:test-purchases', 0))`;
    const [{ total, mine }] = await tx`SELECT coalesce(sum(t.amount_atomic), 0)::text AS total,
      coalesce(sum(t.amount_atomic) FILTER (WHERE l.merchant_id = ${l.merchant_id} OR t.pay_to = ${payTo}), 0)::text AS mine
      FROM test_buys t LEFT JOIN listings l ON l.id = t.listing_id WHERE t.created_at > now() - interval '1 day'`;
    if (BigInt(total) + BigInt(amount) > dailyCap) throw new Error("the market's daily test-purchase budget is spent; try again tomorrow");
    if (BigInt(mine) + BigInt(amount) > perMerchant) throw new Error("this merchant's daily test-purchase budget is spent; try again tomorrow");
    const [r] = await tx`INSERT INTO test_buys (listing_id, pay_to, amount_atomic) VALUES (${l.id}, ${payTo}, ${amount}) RETURNING id`;
    return String(r.id);
  });
}

export async function activate(l: any) {
  const http = buyer(l.url);
  const quote = await fetchQuote(http, l.url, l.method, {});
  const accept = quote.accepts.find(a => a.scheme === SCHEME && a.network === NETWORK && a.asset === USDC);
  if (!accept) throw new Error(`no ${SCHEME}/${NETWORK}/${USDC} option in quote`);
  const b = bazaarOf(quote);
  if (!b) throw new Error("quote has no Bazaar discovery metadata");
  if (b.method !== l.method) throw new Error(`bazaar method ${b.method} != listed ${l.method}`);

  // The test purchase is our money: cap it and apply the same signing checks as agent purchases.
  const cap = TEST_PURCHASE_MAX(l.url);
  if (BigInt(accept.amount) > cap) throw new Error(`price ${toUsd(accept.amount)} USD above test-purchase cap ${toUsd(cap)}`);
  if (!(await knownFeePayers()).has((accept.extra as any)?.feePayer)) throw new Error("quote fee payer is not a known facilitator");
  // Outside merchants: optional allowlist and a daily total. Built-in routes are exempt so bootstrap can re-price them.
  const origin = new URL(l.url).origin;
  const outside = !builtInOrigins().includes(origin);
  // Local shares live on the market's own origin and are gated by owner pairing, not the merchant allowlist.
  const localShare = origin === new URL(PUBLIC_URL).origin;
  if (outside && !localShare) {
    const allow = process.env.MERCHANT_ALLOWLIST?.split(",").map(s => s.trim()).filter(Boolean);
    if (allow?.length && !allow.includes(origin)) throw new Error("this merchant is not on the operator's allowlist");
  }
  const booking = outside ? await reserveTestPurchase(l, accept.payTo, accept.amount) : undefined;
  let signed, txId: string;
  try {
    signed = await signQuote(http, quote, accept);
    txId = checkSigned(signed, process.env.TESTBUYER_ID!, accept);
  } catch (e) { // nothing left our process: give the booking back
    if (booking) await sql`DELETE FROM test_buys WHERE id = ${booking}`;
    throw e;
  }
  // From here the merchant may hold a signed transfer it can settle itself, whatever it answers: the booking stays
  // counted against the daily cap.
  const r = await sendSigned(http, l.url, l.method, b.exampleInput, signed, localShare ? LOCAL_PURCHASE_TIMEOUT_MS : undefined);
  if (!delivered(r.status) || !r.settle?.success) {
    throw new Error(`test purchase failed: HTTP ${r.status} ${JSON.stringify(r.settle ?? r.result).slice(0, 300)}`);
  }

  const metadata = {
    method: l.method, url: l.url, description: merchantText(quote.resource?.description, 500),
    amount: accept.amount, asset: accept.asset, network: accept.network, payTo: accept.payTo,
    inputSchema: b.inputSchema, outputExample: b.outputExample ?? null,
  };
  const serviceName = quote.resource?.serviceName;
  const name = merchantText(serviceName, 80) || null;
  const metadataHash = listingMetadataHash(metadata, name);
  const activated = await sql.begin(async tx => {
    const [u] = await tx`UPDATE listings SET status = 'active', price_atomic = ${accept.amount}, pay_to = ${accept.payTo},
      display_name = ${name}, description = ${metadata.description}, input_schema = ${tx.json(b.inputSchema)}, output_example = ${tx.json(metadata.outputExample)},
      metadata_hash = ${metadataHash}, version = version + 1, updated_at = now()
      WHERE id = ${l.id} AND status = 'verifying' RETURNING id, merchant_id, version`;
    if (!u) throw new Error("listing changed during verification");
    await enqueue(tx as any, listingEvent(l.metadata_hash ? "listing.updated" : "listing.published", { id: u.id, merchantId: u.merchant_id, metadataHash, version: u.version }));
    if (txId) await enqueue(tx as any, paymentEvent({ listingId: u.id, txId, asset: accept.asset, amount: accept.amount }));
    return { listingId: Number(u.id), status: "active", version: u.version, metadataHash, testPurchaseTx: txId };
  });
  // An always-on payee gets an ENS name in the background (never blocks or fails activation). A local share is not a
  // merchant: it is temporary and goes offline, so it never gets a name.
  if (!localShare) queueSpawn(accept.payTo);
  return activated;
}

export async function disableListing(merchant: any, listingId: number) {
  return sql.begin(async tx => {
    const [u] = await tx`UPDATE listings SET status = 'disabled', version = version + 1, updated_at = now()
      WHERE id = ${listingId} AND merchant_id = ${merchant.id} AND status <> 'disabled' RETURNING id, merchant_id, version`;
    if (!u) throw fail("listing not found or already disabled", 404);
    await enqueue(tx as any, listingEvent("listing.disabled", { id: u.id, merchantId: u.merchant_id, version: u.version }));
    return { listingId: Number(u.id), status: "disabled" };
  });
}

export const toUsd = (atomic: bigint | number | string) => Number(atomic) / 10 ** USDC_DECIMALS;
export const toAtomic = (usd: number) => BigInt(Math.round(usd * 10 ** USDC_DECIMALS));

export const listingView = (l: any) => ({
  ...(l.share_id ? { local: { status: availability(l), lastOnline: l.last_online, agentId: l.public_agent_id } } : {}),
  serviceId: String(l.id), merchant: l.merchant_name, name: l.display_name ?? null, method: l.method, url: l.url, description: l.description,
  source: l.source, verified: l.source === "h402", ensName: l.ens_name ?? null, priceUsd: toUsd(l.price_atomic), priceAtomic: String(l.price_atomic), asset: USDC, network: NETWORK, payTo: l.pay_to,
  inputSchema: l.input_schema, outputExample: l.output_example, version: l.version, metadataHash: l.metadata_hash,
});

/**
 * Active listings, optional full-text query and USD price cap. An ENS name matches only names h402 published (ens_names);
 * search never reads the chain: other names go through resolve_agent, which also checks the account's consent.
 */
export async function searchListings(
  q?: string,
  maxPriceUsd?: number,
  { after, method, limit = 50, verifiedOnly = false, localAgentId }: {
    after?: string; method?: string; limit?: number; verifiedOnly?: boolean; localAgentId?: string;
  } = {},
) {
  const rows = await sql`SELECT l.*, m.name AS merchant_name, s.id AS share_id, s.paused, s.expires_at,
    s.healthy, s.last_online, s.relay_instance, e.name AS ens_name, p.public_agent_id FROM listings l JOIN merchants m ON m.id = l.merchant_id
    LEFT JOIN local_shares s ON s.listing_id = l.id
    LEFT JOIN profiles p ON p.id = s.profile_id
    LEFT JOIN ens_names e ON e.pay_to = l.pay_to AND e.status <> 'retired' AND s.id IS NULL -- local shares never carry a name
    WHERE l.status = 'active'
    ${q ? sql`AND (lower(coalesce(e.name, '')) = lower(${q}) OR l.search @@ websearch_to_tsquery('english', ${q}) OR strpos(lower(l.url), lower(${q})) > 0
      OR strpos(lower(l.description), lower(${q})) > 0 OR strpos(lower(l.display_name), lower(${q})) > 0
      OR strpos(lower(m.name), lower(${q})) > 0 OR strpos(l.pay_to, ${q}) > 0)` : sql``}
    ${after ? sql`AND l.id > ${after}` : sql``}
    ${method ? sql`AND l.method = ${method}` : sql``}
    ${verifiedOnly ? sql`AND l.source = 'h402'` : sql``}
    ${localAgentId ? sql`AND p.public_agent_id = ${localAgentId}` : sql``}
    ${maxPriceUsd !== undefined ? sql`AND l.price_atomic <= ${toAtomic(maxPriceUsd).toString()}` : sql``}
    ORDER BY ${q && !after // best match first; paging with after keeps id order
      ? sql`(l.source = 'h402') DESC, ts_rank(l.search, websearch_to_tsquery('english', ${q})) DESC, l.id`
      : sql`l.id`} LIMIT ${limit}`;
  return rows.map(listingView);
}

export async function getActiveListing(id: string | number) {
  const [l] = await sql`SELECT l.*, m.name AS merchant_name, s.id AS share_id, s.paused, s.expires_at,
    s.healthy, s.last_online, s.relay_instance, e.name AS ens_name, p.public_agent_id FROM listings l JOIN merchants m ON m.id = l.merchant_id
    LEFT JOIN local_shares s ON s.listing_id = l.id
    LEFT JOIN profiles p ON p.id = s.profile_id
    LEFT JOIN ens_names e ON e.pay_to = l.pay_to AND e.status <> 'retired' AND s.id IS NULL -- local shares never carry a name
    WHERE l.id = ${Number(id)} AND l.status = 'active'`;
  return l;
}

