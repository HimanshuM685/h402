import { randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import { sql } from "../../../packages/shared/src/db.ts";
import { PUBLIC_URL, NETWORK } from "../../../packages/shared/src/pins.ts";
import { sha256 } from "../../../packages/shared/src/canon.ts";
import { activate } from "./catalog.ts";
import { availability } from "./local-status.ts";
import { walletIssuer, type Profile } from "./signer.ts";

const path = z.string().max(96).regex(/^\/[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/);
const field = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,39}$/)
  .refine(k => !["constructor", "prototype"].includes(k));
export const localInput = {
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().min(1).max(240),
  port: z.number().int().min(1024).max(65535),
  path,
  health_path: path.default("/health"),
  price: z.number().min(0.01).max(1).multipleOf(0.000001).default(0.01),
  payout: z.enum(["agent", "owner"]).default("agent"),
  example: z.record(field, z.union([z.string().max(256), z.boolean(), z.number()]))
    .describe("Public, safe-to-execute test input. Keys and primitive types define the required fields."),
};
const input = z.strictObject(localInput);
export type Config = z.infer<typeof input> & { payTo: string };
export type Share = Parameters<typeof availability>[0] & {
  id: string; profile_id: string; listing_id: string; config: Config; device_hash: string | null;
  generation: string; publication: string; url: string;
};
const origin = new URL(PUBLIC_URL).origin;
const publicPath = (id: string) => `/share/${id}`;

export function shareView(row: Share) {
  const c = row.config;
  return {
    id: row.id, serviceId: row.listing_id, url: row.url, config: c, publication: row.publication,
    status: availability(row), paired: !!row.device_hash, expiresAt: row.expires_at, lastOnline: row.last_online,
    ownerUrl: `${origin}/agent#local-${row.id}`,
    connectorUrl: `${origin}/local-connector.mjs`,
    command: `node local-connector.mjs ${origin} ${row.id} ${c.port} ${c.path} ${c.health_path}`,
  };
}

export async function getShare(id: string) {
  const [row] = await sql<Share[]>`SELECT s.*, l.status AS publication, l.url FROM local_shares s
    JOIN listings l ON l.id = s.listing_id WHERE s.id = ${id}`;
  return row;
}

export async function shares(profile: Profile) {
  const rows = await sql<Share[]>`SELECT s.*, l.status AS publication, l.url FROM local_shares s
    JOIN listings l ON l.id = s.listing_id WHERE s.profile_id = ${profile.id} ORDER BY s.listing_id DESC`;
  return rows.map(shareView);
}

export async function prepareShare(profile: Profile, raw: unknown) {
  if (profile.issuer !== walletIssuer) throw new Error("Connect with a verified owner wallet first.");
  const c = input.parse(raw);
  if (c.price > Number(process.env.TEST_PURCHASE_MAX_USD ?? 0.01)) throw new Error("Price exceeds the market test purchase limit.");
  if (c.path === c.health_path || Buffer.byteLength(JSON.stringify(c.example)) > 768 || Object.keys(c.example).length > 8)
    throw new Error("Use a separate health path and a small public example (up to eight fields, 768 bytes).");
  const payTo = c.payout === "owner" ? profile.subject.slice(NETWORK.length + 1) : profile.hedera_account;
  if (!payTo || !/^0\.0\.[1-9]\d*$/.test(payTo)) throw new Error("Run wallet_status to provision the payout wallet first.");
  const config = { ...c, payTo };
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
  if (availability(row) !== "online") throw new Error("Approve the connector and wait for a healthy connection.");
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
    const result = await activate({ ...listing, localTerms: row.config });
    return { ...shareView(await getShare(id)), testPurchaseTx: result.testPurchaseTx };
  } catch (error) {
    await sql`UPDATE listings SET status = 'pending' WHERE id = ${row.listing_id} AND status = 'verifying'`;
    throw error;
  }
}
