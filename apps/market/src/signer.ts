import { availability, LOCAL_PURCHASE_TIMEOUT_MS } from "./local-status.ts";
// Wallet signer: the only module that decrypts keys. No HTTP routes of its own; MCP/REST handlers call it.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { Ajv, type ValidateFunction } from "ajv";
import { AccountCreateTransaction, Client, Hbar, PrivateKey, TokenAssociateTransaction, TransactionId } from "@hiero-ledger/sdk";
import type { TransactionSql } from "postgres";
import { sql } from "../../../packages/shared/src/db.ts";
import { canonical, sha256 } from "../../../packages/shared/src/canon.ts";
import { enqueue, paymentEvent } from "../../../packages/shared/src/events.ts";
import { knownFeePayers } from "../../../packages/shared/src/facilitators.ts";
import { getTx, mirror, tokenBalance } from "../../../packages/shared/src/mirror.ts";
import { PUBLIC_URL, SITE_URL, USDC, hashscanTx } from "../../../packages/shared/src/pins.ts";
import { bazaarOf, buildMemo, delivered, fetchQuote, httpClientFor, sendSigned, signQuote } from "../../../packages/shared/src/x402buy.ts";
import { getActiveListing, listingMetadataHash, toAtomic, toUsd } from "./catalog.ts";
import { identityStatus } from "./identity.ts";
import { replayCandidates, resolveService } from "./ens-agents.ts";
import { PolicyError, checkQuote, checkSigned } from "./policy.ts";

const settingsUrl = new URL("/agent", PUBLIC_URL).href;

export { knownFeePayers };
export type Profile = { id: string; issuer: string; subject: string; wallet_state: string; hedera_account: string | null; memo: string };
export const walletIssuer = "h402-wallet-owner";

// ---------- key encryption (AES-256-GCM, master key from env; no KMS in a hackathon) ----------
const master = () => {
  const k = Buffer.from(process.env.MASTER_KEY ?? "", "hex");
  if (k.length !== 32) throw new Error("MASTER_KEY must be 32 bytes hex");
  return k;
};
export function seal(plain: Buffer) {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", master(), iv);
  const enc = Buffer.concat([c.update(plain), c.final()]);
  return { enc, iv, tag: c.getAuthTag() };
}
export function open(enc: Buffer, iv: Buffer, tag: Buffer) {
  const d = createDecipheriv("aes-256-gcm", master(), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(enc), d.final()]);
}

// ---------- profiles ----------
export const memoFor = (issuer: string, subject: string) => `wallet:${sha256(`${issuer}|${subject}`).slice(0, 16)}`;

export async function getOrCreateProfile(issuer: string, subject: string): Promise<Profile> {
  await sql`INSERT INTO profiles (issuer, subject, memo) VALUES (${issuer}, ${subject}, ${memoFor(issuer, subject)})
    ON CONFLICT (issuer, subject) DO NOTHING`;
  const [p] = await sql`SELECT * FROM profiles WHERE issuer = ${issuer} AND subject = ${subject}`;
  await sql`INSERT INTO budgets (profile_id, limit_atomic) VALUES (${p.id}, ${toAtomic(Number(process.env.DEFAULT_BUDGET_USD ?? 1)).toString()})
    ON CONFLICT DO NOTHING`;
  return p as unknown as Profile;
}

/** Bearer tokens (v1 auth). Token is shown once; only its hash is stored. */
export async function issueToken(subject: string, expiresAt?: Date) {
  const p = await getOrCreateProfile("h402-bearer", subject);
  const token = `h402_${randomBytes(24).toString("hex")}`;
  await sql`UPDATE profiles SET api_token_hash = ${sha256(token)}, api_token_expires_at = ${expiresAt ?? null} WHERE id = ${p.id}`;
  return { profileId: p.id, token };
}

export async function profileByToken(token: string | undefined): Promise<Profile | undefined> {
  if (!token) return undefined;
  const [p] = await sql`SELECT * FROM profiles WHERE api_token_hash = ${sha256(token)}
    AND (api_token_expires_at IS NULL OR api_token_expires_at > now())`;
  return p as unknown as Profile | undefined;
}

// ---------- wallet creation (idempotent) ----------
let operator: Client | undefined;
const op = () => (operator ??= Client.forTestnet().setOperator(process.env.OPERATOR_ID!, PrivateKey.fromStringECDSA(process.env.OPERATOR_KEY!)));
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

async function loadKey(profileId: string) {
  const [k] = await sql`SELECT * FROM wallet_keys WHERE profile_id = ${profileId}`;
  return k ? PrivateKey.fromBytesECDSA(open(k.enc_key, k.iv, k.tag)) : undefined;
}

/** Find the account by the key's EVM alias (crash recovery), else create it; associate USDC. */
async function createAccount(key: PrivateKey, memo: string) {
  let account = (await mirror<{ account: string }>(`/api/v1/accounts/0x${key.publicKey.toEvmAddress()}`))?.account;
  if (!account) {
    const rc = await (await new AccountCreateTransaction()
      .setECDSAKeyWithAlias(key).setInitialBalance(new Hbar(0)).setAccountMemo(memo)
      .execute(op())).getReceipt(op());
    account = rc.accountId!.toString();
  }
  const assoc = await new TokenAssociateTransaction().setAccountId(account).setTokenIds([USDC]).freezeWith(op()).sign(key);
  await (await assoc.execute(op())).getReceipt(op()).catch(e => {
    if (!String(e).includes("TOKEN_ALREADY_ASSOCIATED")) throw e;
  });
  return account;
}

/**
 * One Hedera account per profile. The key is stored before the account exists and is the account's EVM alias,
 * so after a crash the account is found on the mirror instead of created twice. Concurrent first calls race on a
 * row claim (pending -> creating); losers poll. No DB connection is held during Hedera round-trips.
 */
export async function ensureWallet(p: Profile): Promise<{ account: string; key: PrivateKey }> {
  if (p.wallet_state === "ready" && p.hedera_account) return { account: p.hedera_account, key: (await loadKey(p.id))! };
  if (p.issuer === walletIssuer) {
    // Anyone with a testnet wallet can sign in, and each new account costs the operator HBAR.
    // ponytail: one global hourly cap; per-IP or per-owner limits if sign-ups grow.
    const [{ hour, day }] = await sql`SELECT count(*) FILTER (WHERE creating_at > now() - interval '1 hour')::int AS hour,
      count(*)::int AS day FROM profiles
      WHERE issuer = ${walletIssuer} AND creating_at > now() - interval '1 day' AND id <> ${p.id}`;
    if (hour >= Number(process.env.MAX_NEW_WALLETS_PER_HOUR ?? 20)) {
      throw new PolicyError("rate_limited", "Too many new spending wallets this hour. Try again later.");
    }
    if (day >= Number(process.env.MAX_NEW_WALLETS_PER_DAY ?? 100)) {
      throw new PolicyError("rate_limited", "Too many new spending wallets today. Try again tomorrow.");
    }
  }

  const fresh = seal(Buffer.from(PrivateKey.generateECDSA().toBytesRaw()));
  await sql`INSERT INTO wallet_keys (profile_id, enc_key, iv, tag) VALUES (${p.id}, ${fresh.enc}, ${fresh.iv}, ${fresh.tag})
    ON CONFLICT DO NOTHING`;

  for (let i = 0; i < 90; i++) {
    const [claim] = await sql`UPDATE profiles SET wallet_state = 'creating', creating_at = now()
      WHERE id = ${p.id} AND (wallet_state = 'pending' OR (wallet_state = 'creating' AND creating_at < now() - interval '2 minutes'))
      RETURNING memo`;
    if (claim) {
      const key = (await loadKey(p.id))!;
      try {
        const account = await createAccount(key, claim.memo);
        await sql`UPDATE profiles SET wallet_state = 'ready', hedera_account = ${account} WHERE id = ${p.id}`;
        return { account, key };
      } catch (e) {
        await sql`UPDATE profiles SET wallet_state = 'pending' WHERE id = ${p.id} AND wallet_state = 'creating'`;
        throw e;
      }
    }
    const [cur] = await sql`SELECT wallet_state, hedera_account FROM profiles WHERE id = ${p.id}`;
    if (cur.wallet_state === "ready") return { account: cur.hedera_account, key: (await loadKey(p.id))! };
    await sleep(1000);
  }
  throw Object.assign(new Error("wallet creation still in progress; try again"), { status: 409 });
}

// The owner pays the fee and submits this in their wallet. This adds only a token association on the agent account.
export async function signFundingAssociation(profile: Profile, ownerAccount: string, token: string) {
  if (profile.issuer !== walletIssuer || !profile.hedera_account) throw Object.assign(new Error("A linked agent wallet is required."), { status: 409 });
  const key = await loadKey(profile.id);
  if (!key) throw new Error("This agent wallet’s signing key is unavailable.");
  const tx = new TokenAssociateTransaction().setAccountId(profile.hedera_account).setTokenIds([token])
    .setTransactionId(TransactionId.generate(ownerAccount)).setTransactionValidDuration(120)
    .setMaxTransactionFee(new Hbar(2)).freezeWith(op());
  return tx.sign(key);
}

// ---------- purchases ----------
// States: reserved (budget held, nothing signed) -> signed (tx id stored, may land on-chain) -> settled | failed | released.
// A signed purchase is only released once its tx can no longer land (mirror shows failure, or valid window expired).
const ajv = new Ajv({ allErrors: true, strict: false });
const validators = new Map<string, ValidateFunction>();
const TX_VALID_SECONDS = 180; // Hedera max valid duration
const STALE_RESERVED_MS = 120_000;

function validatorFor(l: any) {
  const key = `${l.id}:${l.version}`;
  let v = validators.get(key);
  if (!v) {
    const { $id: _id, $schema: _s, ...schema } = (l.input_schema ?? {}) as Record<string, unknown>;
    v = ajv.compile(schema);
    validators.set(key, v);
  }
  return v;
}

const bucket = (offset = 0) => `t${Math.floor(Date.now() / 300_000) - offset}`;
/** Durable purchase id. Without a client key, the 5-minute bucket and the previous one are both checked for replays. */
export const purchaseIdFor = (profileId: string, listingId: string, input: unknown, idempotencyKey?: string, offset = 0) =>
  sha256(canonical({ p: String(profileId), l: String(listingId), input, k: idempotencyKey ?? bucket(offset) }));

async function release(id: string, to: "failed" | "released", from: string[]) {
  await sql.begin(async tx => {
    const [u] = await tx`UPDATE purchases SET state = ${to}, updated_at = now() WHERE id = ${id} AND state = ANY(${from}) RETURNING profile_id, amount`;
    if (u) await tx`UPDATE budgets SET reserved = reserved - ${u.amount} WHERE profile_id = ${u.profile_id}`;
  });
}

async function markSettled(id: string) {
  return sql.begin(async tx => {
    const [u] = await tx`SELECT * FROM purchases WHERE id = ${id} FOR UPDATE`;
    if (u.state === "settled") return u.receipt;
    const ev = paymentEvent({ listingId: u.listing_id, txId: u.tx_id, asset: USDC, amount: String(u.amount) });
    const receipt = {
      purchaseId: id, listingId: String(u.listing_id), amount: String(u.amount), amountUsd: toUsd(u.amount), asset: USDC,
      transactionId: u.tx_id, hashscanUrl: hashscanTx(u.tx_id), hcsEventId: ev.eventId,
    };
    if (u.state === "reserved" || u.state === "signed") {
      await tx`UPDATE budgets SET reserved = reserved - ${u.amount}, spent = spent + ${u.amount} WHERE profile_id = ${u.profile_id}`;
    } else { // landed after we gave up on it: record the spend, never drop it
      await tx`UPDATE budgets SET spent = spent + ${u.amount}, limit_atomic = GREATEST(limit_atomic, spent + reserved + ${u.amount})
        WHERE profile_id = ${u.profile_id}`;
    }
    await tx`UPDATE purchases SET state = 'settled', receipt = ${tx.json(receipt)}, updated_at = now() WHERE id = ${id}`;
    await enqueue(tx as any, ev);
    return receipt;
  });
}

/** Resolve a purchase that has a tx id: settled, failed, or unknown (may still land). */
async function reconcile(p: { id: string; tx_id: string | null }): Promise<"settled" | "failed" | "unknown"> {
  if (!p.tx_id) return "unknown";
  let t;
  try { t = await getTx(p.tx_id); } catch { return "unknown"; } // mirror error is not "not found": never release on it
  if (t?.result === "SUCCESS") { await markSettled(p.id); return "settled"; }
  if (t) { await release(p.id, "failed", ["signed"]); return "failed"; }
  const validStart = Number(p.tx_id.split(/[@-]/)[1]?.split(".")[0]);
  if (validStart && Date.now() / 1000 > validStart + TX_VALID_SECONDS + 30) { await release(p.id, "released", ["signed"]); return "failed"; }
  return "unknown";
}

const RECONCILE_EVERY_MS = 30_000;
let reconcileTimer: ReturnType<typeof setTimeout> | undefined;
let reconciling = false;
let rerun = false; // a kick arrived mid-pass: the pass may have missed that purchase

/**
 * Settle or release signed purchases; release reservations abandoned before signing. No polling (Neon bills compute
 * while the database is awake): runs at boot, after a purchase starts, and on DB-backed requests (index.ts), and
 * re-arms only while unfinished purchases exist.
 */
export function kickReconciler(delayMs = RECONCILE_EVERY_MS) {
  if (reconciling) { rerun = true; return; }
  if (reconcileTimer) return;
  reconcileTimer = setTimeout(async () => {
    reconcileTimer = undefined;
    reconciling = true;
    rerun = false;
    let pending = false;
    try {
      for (const p of await sql`SELECT id, tx_id FROM purchases WHERE state = 'signed' AND updated_at < now() - interval '20 seconds' LIMIT 50`) {
        await reconcile(p as any).catch(e => console.error("reconcile", p.id, e.message));
      }
      for (const p of await sql`SELECT id FROM purchases WHERE state = 'reserved' AND updated_at < now() - interval '5 minutes'`) {
        await release(p.id, "released", ["reserved"]);
      }
      [{ pending }] = await sql`SELECT EXISTS (SELECT 1 FROM purchases WHERE state IN ('signed','reserved')) AS pending`;
    } catch (e) { console.error("reconciler:", (e as Error).message); pending = true; }
    finally { reconciling = false; }
    if (pending || rerun) kickReconciler();
  }, delayMs);
}

const done = (row: any, note: string) => ({ receipt: row.receipt, result: row.result, replayed: true, note });

function requireNotBlocked(blocked: unknown) {
  if (blocked) throw new PolicyError("endpoint_blocked", `The wallet owner blocked this endpoint in ${new URL("/agent", PUBLIC_URL)}.`);
}

async function lockApproval(tx: TransactionSql, profile: Profile, listing: { id: string; version: number }) {
  if (profile.issuer !== walletIssuer) return;
  await tx`SELECT 1 FROM budgets WHERE profile_id = ${profile.id} FOR UPDATE`;
  const [l] = await tx`SELECT EXISTS (SELECT 1 FROM blocked_listings WHERE profile_id = ${profile.id} AND listing_id = l.id) AS blocked
    FROM listings l WHERE l.id = ${listing.id} AND l.status = 'active' AND l.version = ${listing.version} FOR SHARE OF l`;
  if (!l) throw new PolicyError("not_found", "This listing changed or was removed. Search for it again.");
  requireNotBlocked(l.blocked);
}

/**
 * call_service by serviceId or ENS name. A retry with the same idempotency_key gets its settled receipt even when the
 * name cannot be checked or paid right now (chain down, name paused): the earlier purchase already passed the checks.
 */
export async function callByService(p: Profile, service: string, path: string | undefined, input: unknown, maxPriceUsd: number, idempotencyKey?: string) {
  let target: { serviceId: string; ensName?: string };
  try { target = await resolveService(service, path); }
  catch (e) {
    if (!(e instanceof PolicyError) || !e.code.startsWith("ens_") || !idempotencyKey) throw e;
    const ids = (await replayCandidates(service, path)).map(l => purchaseIdFor(p.id, l, input, idempotencyKey));
    const [prev] = ids.length ? await sql`SELECT * FROM purchases WHERE id = ANY(${ids}) AND state = 'settled' LIMIT 1` : [];
    if (!prev) throw e;
    return { serviceId: String(prev.listing_id), ...done(prev, "already paid; no second charge") };
  }
  const out = await callService(p, target.serviceId, input, maxPriceUsd, idempotencyKey);
  return target.ensName ? { ensName: target.ensName, serviceId: target.serviceId, ...out } : out;
}

export async function callService(p: Profile, serviceId: string, input: unknown, maxPriceUsd: number, idempotencyKey?: string) {
  if (!Number.isFinite(maxPriceUsd) || !(maxPriceUsd > 0)) throw new PolicyError("bad_input", "max_price must be a finite positive number");
  const l = await getActiveListing(serviceId);
  if (!l) throw new PolicyError("not_found", `No active listing ${serviceId}. Use search_services to find a current serviceId.`);
  const validate = validatorFor(l);
  if (!validate(input)) throw new PolicyError("bad_input", ajv.errorsText(validate.errors));

  const id = purchaseIdFor(p.id, l.id, input, idempotencyKey);
  const ids = idempotencyKey ? [id] : [id, purchaseIdFor(p.id, l.id, input, undefined, 1)];
  for (const prev of await sql`SELECT * FROM purchases WHERE id = ANY(${ids})`) {
    if (prev.state === "settled") return done(prev, "already paid; no second charge");
    if (prev.state === "signed") {
      const s = await reconcile(prev as any);
      if (s === "settled") return done((await sql`SELECT * FROM purchases WHERE id = ${prev.id}`)[0], "earlier attempt settled");
      if (s === "unknown") throw new PolicyError("in_progress", `earlier attempt ${prev.tx_id} may still settle; retry after it expires (<=3 min). It will not pay twice.`);
    }
    if (prev.state === "reserved") {
      if (Date.now() - new Date(prev.updated_at).getTime() < STALE_RESERVED_MS) throw new PolicyError("in_progress", "same purchase is already in progress");
      await release(prev.id, "released", ["reserved"]);
    }
  }

  if (l.share_id && availability(l as any) !== "online") throw new PolicyError("unavailable", "This local endpoint is offline or paused.");
  if (p.issuer === walletIssuer) {
    const [blocked] = await sql`SELECT 1 FROM blocked_listings WHERE profile_id = ${p.id} AND listing_id = ${l.id}`;
    requireNotBlocked(blocked);
    const [budget] = await sql`SELECT limit_atomic - spent - reserved AS remaining FROM budgets WHERE profile_id = ${p.id}`;
    if (BigInt(budget.remaining) <= 0n) throw new PolicyError("over_budget", `The agent has no remaining budget. Ask the owner to raise the cap at ${settingsUrl}.`);
  }

  const wallet = await ensureWallet(p);
  const http = httpClientFor(wallet.account, wallet.key, buildMemo(new URL(l.url).pathname));
  const quote = await fetchQuote(http, l.url, l.method, input) // the merchant's fault, not ours: pass the reason on
    .catch(e => { throw Object.assign(new Error(`merchant quote failed: ${(e as Error).message}`), { status: 502 }); });
  const accept = checkQuote(quote, { payTo: l.pay_to, priceAtomic: BigInt(l.price_atomic) }, toAtomic(maxPriceUsd), await knownFeePayers());
  const amount = accept.amount;
  if (p.issuer === walletIssuer && await tokenBalance(wallet.account, USDC) < BigInt(amount)) {
    throw new PolicyError("insufficient_funds", `The wallet ${wallet.account} has too little USDC (${USDC}). Call request_wallet_funding and show the owner the approval link, or send testnet USDC to it; retry once wallet_status shows the balance.`);
  }

  // Reserve budget and claim the purchase id atomically, before any signing.
  const attempt = randomBytes(8).toString("hex");
  await sql.begin(async tx => {
    await lockApproval(tx, p, l as unknown as { id: string; version: number });
    const ok = await tx`UPDATE budgets SET reserved = reserved + ${amount}
      WHERE profile_id = ${p.id} AND spent + reserved + ${amount} <= limit_atomic RETURNING 1`;
    if (!ok.length) throw new PolicyError("over_budget", `This call costs ${toUsd(amount)} USD, more than the remaining budget. Ask the owner to raise the cap at ${settingsUrl}.`);
    const claimed = await tx`INSERT INTO purchases (id, profile_id, listing_id, amount, state, attempt) VALUES (${id}, ${p.id}, ${l.id}, ${amount}, 'reserved', ${attempt})
      ON CONFLICT (id) DO UPDATE SET state = 'reserved', amount = EXCLUDED.amount, attempt = EXCLUDED.attempt, tx_id = NULL, result = NULL, updated_at = now()
      WHERE purchases.state IN ('failed','released') RETURNING 1`;
    if (!claimed.length) throw new PolicyError("in_progress", "same purchase is already in progress");
  });
  kickReconciler(); // this purchase may need settling or releasing if the call below is interrupted

  let signed;
  let txId: string;
  try {
    signed = await signQuote(http, quote, accept);
    txId = checkSigned(signed, wallet.account, accept);
    // Recheck after signing. The bytes remain private until the signed state is committed.
    await sql.begin(async tx => {
      await lockApproval(tx, p, l as unknown as { id: string; version: number });
      const [owns] = await tx`UPDATE purchases SET state = 'signed', tx_id = ${txId}, updated_at = now()
        WHERE id = ${id} AND state = 'reserved' AND attempt = ${attempt} RETURNING 1`;
      if (!owns) throw new PolicyError("in_progress", "purchase was taken over by another attempt; nothing was sent");
    });
  } catch (e) { await sql.begin(async tx => {
    const [u] = await tx`UPDATE purchases SET state = 'failed', updated_at = now() WHERE id = ${id} AND state = 'reserved' AND attempt = ${attempt} RETURNING profile_id, amount`;
    if (u) await tx`UPDATE budgets SET reserved = reserved - ${u.amount} WHERE profile_id = ${u.profile_id}`;
  }); throw e; }

  let r;
  try { r = await sendSigned(http, l.url, l.method, input, signed, l.share_id ? LOCAL_PURCHASE_TIMEOUT_MS : undefined); }
  catch {
    if (await reconcile({ id, tx_id: txId }) === "settled") return done((await sql`SELECT * FROM purchases WHERE id = ${id}`)[0], "paid; response lost in transit");
    throw new PolicyError("in_progress", `payment outcome unknown (tx ${txId}); retry with the same idempotency key, it will not pay twice`);
  }

  if (!delivered(r.status)) {
    // Not settled by the route, but the signed transfer stays valid until it expires: keep it 'signed' with budget held.
    throw new PolicyError("not_delivered", `route answered HTTP ${r.status}; not settled by the route. Tx ${txId} expires within 3 min; ` +
      `budget stays reserved until then and a retry with the same key will not pay twice. ${JSON.stringify(r.result).slice(0, 300)}`);
  }
  await sql`UPDATE purchases SET result = ${sql.json(r.result as any)} WHERE id = ${id}`;
  // The tx id we signed and checked is the record; the merchant's PAYMENT-RESPONSE is only a hint.
  if (r.settle?.success) return { receipt: await markSettled(id), result: r.result, replayed: false };
  await sleep(4000);
  if (await reconcile({ id, tx_id: txId }) === "settled") {
    return { receipt: (await sql`SELECT receipt FROM purchases WHERE id = ${id}`)[0].receipt, result: r.result, replayed: false };
  }
  return { receipt: null, result: r.result, replayed: false, status: "settlement_pending", purchaseId: id, transactionId: txId,
    note: "delivered; settlement not yet visible on the mirror. The reconciler records it when it lands." };
}

export async function walletStatus(p: Profile, provision = true) {
  const account = p.hedera_account ?? (provision ? (await ensureWallet(p)).account : null);
  const [[b], identity, balanceUsd] = await Promise.all([
    sql`SELECT * FROM budgets WHERE profile_id = ${p.id}`,
    account ? identityStatus(account) : null,
    account ? tokenBalance(account, USDC).then(toUsd).catch(() => null) : null,
  ]);
  return {
    agentId: `h402:profile:${p.id}`, accountId: account, network: "hedera:testnet", asset: USDC,
    identity, balanceUsd,
    budget: { limitUsd: toUsd(b.limit_atomic), spentUsd: toUsd(b.spent), reservedUsd: toUsd(b.reserved),
      remainingUsd: toUsd(BigInt(b.limit_atomic) - BigInt(b.spent) - BigInt(b.reserved)) },
    fund: account ? `Send testnet USDC (${USDC}) to ${account}; faucet: https://faucet.circle.com (Hedera Testnet)` : null,
    hashscan: account ? `https://hashscan.io/testnet/account/${account}` : null,
    dashboard: p.issuer === walletIssuer ? new URL("/agent", PUBLIC_URL).href : SITE_URL,
  };
}

export async function agentReceipts(profile: Profile, limit: number) {
  const rows = await sql`SELECT p.id AS "purchaseId", p.listing_id::text AS "serviceId", l.display_name AS name, l.method, l.url,
      p.updated_at AS "settledAt", p.receipt
    FROM purchases p LEFT JOIN listings l ON l.id = p.listing_id
    WHERE p.profile_id = ${profile.id} AND p.state = 'settled' AND p.receipt IS NOT NULL
    ORDER BY p.updated_at DESC, p.id DESC LIMIT ${limit}`;
  return rows;
}

/** Origins allowed for on-demand listing import via call_url (package-agent suppliers). */
function externalBuyOrigins(): Set<string> {
  // `||`: compose passes an empty string when .env leaves it unset.
  const raw = process.env.EXTERNAL_BUY_ORIGINS || "https://tinyx402.007575.xyz,https://api.testnet.kashf.dev";
  return new Set(raw.split(",").map(s => s.trim().replace(/\/+$/, "")).filter(Boolean));
}

/**
 * Find an active listing by URL, or import one from a live 402 quote when the origin is allowlisted.
 * Used by the package (report) agent to buy tinyx402 routes that are not yet in the Bazaar catalog.
 */
export async function ensureListingForUrl(url: string, method: string, probeInput: unknown = {}) {
  const href = (() => {
    const u = URL.parse(url);
    if (!u || u.protocol !== "https:") throw new PolicyError("bad_input", "url must be https");
    return u.href;
  })();
  const verb = method.toUpperCase();
  if (!["GET", "POST", "PUT", "PATCH", "DELETE"].includes(verb)) throw new PolicyError("bad_input", "unsupported method");

  const [existing] = await sql`SELECT id::text FROM listings WHERE url = ${href} AND status = 'active'`;
  if (existing) return existing.id as string;

  const origin = new URL(href).origin;
  if (!externalBuyOrigins().has(origin)) {
    throw new PolicyError("not_found", `no active listing for ${href}; origin not in EXTERNAL_BUY_ORIGINS`);
  }

  // Probe without a wallet: we only need PAYMENT-REQUIRED + Bazaar extension to seed the catalog row.
  const send = () => {
    const u = new URL(href);
    const body = probeInput ?? {};
    if (verb === "GET" || verb === "HEAD" || verb === "DELETE") {
      for (const [k, v] of Object.entries(body as Record<string, unknown>)) {
        u.searchParams.set(k, typeof v === "string" ? v : JSON.stringify(v));
      }
      return fetch(u, { method: verb, redirect: "manual", signal: AbortSignal.timeout(30_000) });
    }
    return fetch(u, {
      method: verb, redirect: "manual", signal: AbortSignal.timeout(30_000),
      headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
  };
  const r = await send();
  if (r.status !== 402) throw Object.assign(new Error(`expected 402 from ${href}, got ${r.status}`), { status: 502 });
  const header = r.headers.get("payment-required") ?? r.headers.get("PAYMENT-REQUIRED");
  if (!header) throw Object.assign(new Error(`no PAYMENT-REQUIRED from ${href}`), { status: 502 });
  let quote: any;
  try { quote = JSON.parse(Buffer.from(header, "base64url").toString("utf8")); }
  catch {
    try { quote = JSON.parse(Buffer.from(header, "base64").toString("utf8")); }
    catch { throw Object.assign(new Error("unreadable PAYMENT-REQUIRED"), { status: 502 }); }
  }
  const accept = (quote.accepts ?? []).find((a: any) => a.asset === USDC && a.network === "hedera:testnet" && a.scheme === "exact");
  if (!accept) throw Object.assign(new Error("quote has no Hedera USDC accept"), { status: 502 });
  const bazaar = bazaarOf(quote as any);
  const inputSchema = bazaar?.inputSchema ?? {};
  const description = String(quote.resource?.description ?? quote.error ?? href).slice(0, 500);
  const displayName = String(quote.resource?.serviceName ?? new URL(href).hostname).slice(0, 80);
  const metadataHash = listingMetadataHash({
    method: verb, url: href, description, amount: String(accept.amount), asset: USDC,
    network: "hedera:testnet", payTo: accept.payTo, inputSchema, outputExample: bazaar?.outputExample ?? null,
  }, displayName);

  const id = await sql.begin(async tx => {
    await tx`INSERT INTO merchants (name, base_url, owner_label, challenge, token_hash)
      VALUES (${new URL(origin).hostname}, ${origin}, 'outside', ${randomBytes(16).toString("hex")}, ${"bazaar:" + origin})
      ON CONFLICT (token_hash) DO NOTHING`;
    const [m] = await tx`SELECT id FROM merchants WHERE token_hash = ${"bazaar:" + origin}`;
    const [l] = await tx`INSERT INTO listings (merchant_id, method, url, description, price_atomic, pay_to, display_name,
        input_schema, output_example, metadata_hash, version, status, source)
      VALUES (${m.id}, ${verb}, ${href}, ${description}, ${String(accept.amount)}, ${accept.payTo}, ${displayName},
        ${tx.json(inputSchema as any)}, ${tx.json((bazaar?.outputExample ?? null) as any)}, ${metadataHash}, 1, 'active', 'bazaar')
      ON CONFLICT (url) DO UPDATE SET method = EXCLUDED.method, description = EXCLUDED.description,
        price_atomic = EXCLUDED.price_atomic, pay_to = EXCLUDED.pay_to, display_name = EXCLUDED.display_name,
        input_schema = EXCLUDED.input_schema, output_example = EXCLUDED.output_example, metadata_hash = EXCLUDED.metadata_hash,
        status = 'active', version = listings.version + 1, updated_at = now()
      WHERE listings.source = 'bazaar'
      RETURNING id::text`;
    return l?.id as string;
  });
  if (!id) {
    const [again] = await sql`SELECT id::text FROM listings WHERE url = ${href} AND status = 'active'`;
    if (!again) throw new PolicyError("not_found", `could not import listing for ${href}`);
    return again.id as string;
  }
  return id;
}

/** Buy by URL: import allowlisted endpoints into the catalog when needed, then call_service. */
export async function callUrl(
  p: Profile, url: string, method: string, input: unknown, maxPriceUsd: number, idempotencyKey?: string,
) {
  const serviceId = await ensureListingForUrl(url, method, input);
  return callService(p, serviceId, input, maxPriceUsd, idempotencyKey);
}
