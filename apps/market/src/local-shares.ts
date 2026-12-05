import { randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import { sql } from "../../../packages/shared/src/db.ts";
import { PUBLIC_URL } from "../../../packages/shared/src/pins.ts";
import { sha256 } from "../../../packages/shared/src/canon.ts";
import { activate } from "./catalog.ts";
import { availability } from "./local-status.ts";
import { walletIssuer, type Profile } from "./signer.ts";

const path = z.string().max(96).regex(/^\/[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/);
// The local API is itself an x402 v2 endpoint. Its live 402 quote sets the price, payee and Bazaar metadata.
export const localInput = {
  name: z.string().trim().min(1).max(80).describe("Merchant name shown in the marketplace"),
  port: z.number().int().min(1024).max(65535),
  path: path.describe("The x402-protected POST route on 127.0.0.1"),
  health_path: path.default("/health").describe("A free GET route that answers 2xx while the API is up"),
};
const input = z.strictObject(localInput);
export type Config = z.infer<typeof input>;
export type Share = Parameters<typeof availability>[0] & {
  id: string; profile_id: string; listing_id: string; config: Config; device_hash: string | null;
  generation: string; publication: string; url: string;
  price_atomic: string | null; pay_to: string | null; description: string | null; display_name: string | null;
};
const origin = new URL(PUBLIC_URL).origin;
const publicPath = (id: string) => `/share/${id}`;

export function shareView(row: Share) {
  const c = row.config;
  return {
    id: row.id, serviceId: row.listing_id, url: row.url, config: c, publication: row.publication,
    terms: row.pay_to ? { name: row.display_name, description: row.description, priceUsd: Number(row.price_atomic) / 1e6, payTo: row.pay_to } : null,
    status: availability(row), paired: !!row.device_hash, expiresAt: row.expires_at, lastOnline: row.last_online,
    ownerUrl: `${origin}/agent#local-${row.id}`,
    connectorUrl: `${origin}/local-connector.mjs`,
    command: `node local-connector.mjs ${origin} ${row.id} ${c.port} ${c.path} ${c.health_path}`,
  };
}

export async function getShare(id: string) {
  const [row] = await sql<Share[]>`SELECT s.*, l.status AS publication, l.url, l.price_atomic, l.pay_to,
    l.description, l.display_name FROM local_shares s
    JOIN listings l ON l.id = s.listing_id WHERE s.id = ${id}`;
  return row;
}

export async function shares(profile: Profile) {
  const rows = await sql<Share[]>`SELECT s.*, l.status AS publication, l.url, l.price_atomic, l.pay_to,
    l.description, l.display_name FROM local_shares s
    JOIN listings l ON l.id = s.listing_id WHERE s.profile_id = ${profile.id} ORDER BY s.listing_id DESC`;
  return rows.map(shareView);
}

export async function prepareShare(profile: Profile, raw: unknown) {
  if (profile.issuer !== walletIssuer) throw new Error("Connect with a verified owner wallet first.");
  const config = input.parse(raw);
  if (config.path === config.health_path) throw new Error("Use a separate, unpaid health path.");
  const c = config;
  const id = await sql.begin(async tx => {
    await tx`SELECT id FROM profiles WHERE id = ${profile.id} FOR UPDATE`;
    const existing = await tx`SELECT id, config = ${tx.json(config)} AS same FROM local_shares WHERE profile_id = ${profile.id}`;
    const same = existing.find(r => r.same);
    if (same) return String(same.id);
    if (existing.length >= 10) throw new Error("Limit of 10 local shares per profile.");
    const id = randomUUID();
    // Reserved server-issued listing. No merchant bearer is distributed and no shared domain challenge is used.
    const [m] = await tx`INSERT INTO merchants (name, base_url, challenge, token_hash, verified_at)
      VALUES (${c.name}, ${origin}, ${randomUUID()}, ${sha256(randomBytes(32).toString("hex"))}, now()) RETURNING id`;
    const [l] = await tx`INSERT INTO listings (merchant_id, method, url)
      VALUES (${m.id}, 'POST', ${origin + publicPath(id)}) RETURNING id`;
    await tx`INSERT INTO local_shares (id, profile_id, listing_id, config)
      VALUES (${id}, ${profile.id}, ${l.id}, ${tx.json(config)})`;
    return id;
  });
  return shareView(await getShare(id));
}

export const changeSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("pair"), fingerprint: z.string().regex(/^[0-9a-f]{64}$/) }),
  z.object({ action: z.enum(["pause", "resume", "revoke"]) }),
]);

export async function changeShare(profile: Profile, id: string, change: z.infer<typeof changeSchema>) {
  const { action } = change;
  const enabled = action === "resume" || action === "pair";
  const [updated] = await sql`UPDATE local_shares SET paused = ${!enabled}, healthy = false,
    generation = generation + 1,
    device_hash = ${action === "pair" ? change.fingerprint : action === "revoke" ? null : sql`device_hash`},
    expires_at = ${enabled ? sql`now() + interval '24 hours'` : null}
    WHERE profile_id = ${profile.id} AND id = ${id}
    ${action === "resume" ? sql`AND device_hash IS NOT NULL` : sql``}
    RETURNING id`;
  if (!updated) throw new Error("Share unavailable or device needs pairing.");
  return shareView(await getShare(id));
}

export async function publishShare(profile: Profile, id: string) {
  const row = await getShare(id);
  if (!row || String(row.profile_id) !== String(profile.id)) throw new Error("No such share.");
  if (row.publication === "active") return shareView(row);
  if (availability(row) !== "online") throw new Error("Pair the connector in agent settings and wait for a healthy connection.");
  const listing = await sql.begin(async tx => {
    const [claimed] = await tx`UPDATE local_shares SET last_test = now() WHERE id = ${id}
      AND generation = ${row.generation} AND (last_test IS NULL OR last_test < now() - interval '5 minutes')
      RETURNING listing_id`;
    if (!claimed) throw new Error("Wait five minutes between verification attempts.");
    const [l] = await tx`UPDATE listings SET status = 'verifying', updated_at = now()
      WHERE id = ${claimed.listing_id} AND status IN ('pending','verifying') RETURNING *`;
    if (!l) throw new Error("Listing changed.");
    return l;
  });
  try {
    // The same checks as any merchant: exact/hedera:testnet/USDC quote, Bazaar metadata, a known facilitator
    // fee payer, the test purchase cap, and a settled purchase of the API's own example input.
    const result = await activate(listing);
    return { ...shareView(await getShare(id)), testPurchaseTx: result.testPurchaseTx };
  } catch (error) {
    await sql`UPDATE listings SET status = 'pending' WHERE id = ${row.listing_id} AND status = 'verifying'`;
    throw error;
  }
}
