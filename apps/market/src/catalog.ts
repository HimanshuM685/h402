// Catalog: merchants register routes, prove control, and a route goes active only after a settled test purchase.
import { randomBytes } from "node:crypto";
import { PrivateKey } from "@hiero-ledger/sdk";
import { sql } from "../../../packages/shared/src/db.ts";
import { canonical, sha256 } from "../../../packages/shared/src/canon.ts";
import { enqueue, listingEvent, paymentEvent } from "../../../packages/shared/src/events.ts";
import { NETWORK, SCHEME, USDC, USDC_DECIMALS } from "../../../packages/shared/src/pins.ts";
import { bazaarOf, fetchQuote, httpClientFor, payQuote } from "../../../packages/shared/src/x402buy.ts";

let testBuyer: ReturnType<typeof httpClientFor> | undefined;
const buyer = () => (testBuyer ??= httpClientFor(process.env.TESTBUYER_ID!, PrivateKey.fromStringECDSA(process.env.TESTBUYER_KEY!)));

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

export async function addListing(merchant: any, method: string, path: string) {
  const url = new URL(path, merchant.base_url).toString();
  if (new URL(url).origin !== merchant.base_url) throw new Error("route must be on the merchant's own origin");
  const [l] = await sql`INSERT INTO listings (merchant_id, method, url) VALUES (${merchant.id}, ${method.toUpperCase()}, ${url})
    ON CONFLICT (url) DO UPDATE SET method = EXCLUDED.method WHERE listings.merchant_id = ${merchant.id} RETURNING id, status`;
  if (!l) throw new Error("route already listed by another merchant");
  return { listingId: Number(l.id), status: l.status };
}

/** Check the challenge, then test-buy each pending listing; activate those that settle. */
export async function verifyMerchant(merchant: any) {
  const res = await fetch(`${merchant.base_url}/.well-known/market-challenge`, { signal: AbortSignal.timeout(10_000) });
  const served = (await res.text()).split(/\r?\n/).map(s => s.trim());
  if (!served.includes(merchant.challenge)) throw new Error("challenge not found at /.well-known/market-challenge");
  await sql`UPDATE merchants SET verified_at = now() WHERE id = ${merchant.id}`;
  const pending = await sql`SELECT * FROM listings WHERE merchant_id = ${merchant.id} AND status = 'pending'`;
  const results = [];
  for (const l of pending) {
    try { results.push(await activate(l)); }
    catch (e) { results.push({ listingId: Number(l.id), status: "pending", error: (e as Error).message }); }
  }
  return results;
}

async function activate(l: any) {
  const quote = await fetchQuote(buyer(), l.url, l.method, {});
  const accept = quote.accepts.find(a => a.scheme === SCHEME && a.network === NETWORK && a.asset === USDC);
  if (!accept) throw new Error(`no ${SCHEME}/${NETWORK}/${USDC} option in quote`);
  const b = bazaarOf(quote);
  if (!b) throw new Error("quote has no Bazaar discovery metadata");
  if (b.method !== l.method) throw new Error(`bazaar method ${b.method} != listed ${l.method}`);

  const r = await payQuote(buyer(), l.url, l.method, b.exampleInput, quote, accept);
  if (r.status !== 200 || !r.settle?.success || !r.settle.transaction) {
    throw new Error(`test purchase failed: HTTP ${r.status} ${JSON.stringify(r.settle ?? r.result)}`);
  }

  const metadata = {
    method: l.method, url: l.url, description: quote.resource?.description ?? "",
    amount: accept.amount, asset: accept.asset, network: accept.network, payTo: accept.payTo,
    inputSchema: b.inputSchema, outputExample: b.outputExample ?? null,
  };
  const metadataHash = sha256(canonical(metadata));
  const txId = r.settle.transaction;
  return sql.begin(async tx => {
    const [u] = await tx`UPDATE listings SET status = 'active', price_atomic = ${accept.amount}, pay_to = ${accept.payTo},
      description = ${metadata.description}, input_schema = ${tx.json(b.inputSchema)}, output_example = ${tx.json(metadata.outputExample)},
      metadata_hash = ${metadataHash}, version = version + 1 WHERE id = ${l.id} RETURNING id, merchant_id, version`;
    await enqueue(tx as any, listingEvent("listing.published", { id: u.id, merchantId: u.merchant_id, metadataHash, version: u.version }));
    await enqueue(tx as any, paymentEvent({ listingId: u.id, txId, asset: accept.asset, amount: accept.amount }));
    return { listingId: Number(u.id), status: "active", version: u.version, metadataHash, testPurchaseTx: txId };
  });
}

export async function disableListing(merchant: any, listingId: number) {
  return sql.begin(async tx => {
    const [u] = await tx`UPDATE listings SET status = 'disabled', version = version + 1
      WHERE id = ${listingId} AND merchant_id = ${merchant.id} RETURNING id, merchant_id, version`;
    if (!u) throw new Error("listing not found");
    await enqueue(tx as any, listingEvent("listing.disabled", { id: u.id, merchantId: u.merchant_id, version: u.version }));
    return { listingId: Number(u.id), status: "disabled" };
  });
}

export const toUsd = (atomic: bigint | number | string) => Number(atomic) / 10 ** USDC_DECIMALS;
export const toAtomic = (usd: number) => BigInt(Math.round(usd * 10 ** USDC_DECIMALS));

export const listingView = (l: any) => ({
  serviceId: String(l.id), merchant: l.merchant_name, method: l.method, url: l.url, description: l.description,
  priceUsd: toUsd(l.price_atomic), priceAtomic: String(l.price_atomic), asset: USDC, network: NETWORK, payTo: l.pay_to,
  inputSchema: l.input_schema, outputExample: l.output_example, version: l.version, metadataHash: l.metadata_hash,
});

/** Active listings, optional full-text query and USD price cap. */
export async function searchListings(q?: string, maxPriceUsd?: number) {
  const rows = await sql`SELECT l.*, m.name AS merchant_name FROM listings l JOIN merchants m ON m.id = l.merchant_id
    WHERE l.status = 'active'
    ${q ? sql`AND (l.search @@ websearch_to_tsquery('english', ${q}) OR l.url ILIKE ${"%" + q + "%"} OR l.description ILIKE ${"%" + q + "%"})` : sql``}
    ${maxPriceUsd !== undefined ? sql`AND l.price_atomic <= ${toAtomic(maxPriceUsd).toString()}` : sql``}
    ORDER BY l.id LIMIT 50`;
  return rows.map(listingView);
}

export async function getActiveListing(id: string | number) {
  const [l] = await sql`SELECT l.*, m.name AS merchant_name FROM listings l JOIN merchants m ON m.id = l.merchant_id
    WHERE l.id = ${Number(id)} AND l.status = 'active'`;
  return l;
}
