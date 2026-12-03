// Wallet signer: the only module that decrypts keys. No HTTP routes of its own; MCP/REST handlers call it.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { Ajv } from "ajv";
import { AccountCreateTransaction, Client, Hbar, PrivateKey, TokenAssociateTransaction } from "@hiero-ledger/sdk";
import { sql } from "../../../packages/shared/src/db.ts";
import { canonical, sha256 } from "../../../packages/shared/src/canon.ts";
import { enqueue, paymentEvent } from "../../../packages/shared/src/events.ts";
import { getTx, mirror, tokenBalance } from "../../../packages/shared/src/mirror.ts";
import { FACILITATOR_URL, USDC, hashscanTx } from "../../../packages/shared/src/pins.ts";
import { fetchQuote, httpClientFor, sendSigned, signQuote } from "../../../packages/shared/src/x402buy.ts";
import { getActiveListing, toAtomic, toUsd } from "./catalog.ts";
import { PolicyError, checkQuote, checkSigned } from "./policy.ts";

export type Profile = { id: string; issuer: string; subject: string; wallet_state: string; hedera_account: string | null; memo: string };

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
export async function issueToken(subject: string) {
  const p = await getOrCreateProfile("h402-bearer", subject);
  const token = `h402_${randomBytes(24).toString("hex")}`;
  await sql`UPDATE profiles SET api_token_hash = ${sha256(token)} WHERE id = ${p.id}`;
  return { profileId: p.id, token };
}

export async function profileByToken(token: string | undefined): Promise<Profile | undefined> {
  if (!token) return undefined;
  const [p] = await sql`SELECT * FROM profiles WHERE api_token_hash = ${sha256(token)}`;
  return p as unknown as Profile | undefined;
}

// ---------- wallet creation (idempotent) ----------
let operator: Client | undefined;
const op = () => (operator ??= Client.forTestnet().setOperator(process.env.OPERATOR_ID!, PrivateKey.fromStringECDSA(process.env.OPERATOR_KEY!)));

async function loadKey(profileId: string, db: any = sql) {
  const [k] = await db`SELECT * FROM wallet_keys WHERE profile_id = ${profileId}`;
  return k ? PrivateKey.fromBytesECDSA(open(k.enc_key, k.iv, k.tag)) : undefined;
}

/**
 * One Hedera account per profile. The key is stored before the account is created, and the account is
 * created with that key as its EVM alias, so after a crash we find it on the mirror node instead of creating twice.
 * A per-profile advisory lock serialises concurrent first calls.
 */
export async function ensureWallet(p: Profile): Promise<{ account: string; key: PrivateKey }> {
  if (p.wallet_state === "ready" && p.hedera_account) return { account: p.hedera_account, key: (await loadKey(p.id))! };

  const fresh = seal(Buffer.from(PrivateKey.generateECDSA().toBytesRaw()));
  await sql`INSERT INTO wallet_keys (profile_id, enc_key, iv, tag) VALUES (${p.id}, ${fresh.enc}, ${fresh.iv}, ${fresh.tag})
    ON CONFLICT DO NOTHING`;

  return sql.begin(async tx => {
    await tx`SELECT pg_advisory_xact_lock(${Number(p.id)})`;
    const [cur] = await tx`SELECT * FROM profiles WHERE id = ${p.id}`;
    const key = (await loadKey(p.id, tx))!;
    if (cur.wallet_state === "ready") return { account: cur.hedera_account as string, key };

    const evm = key.publicKey.toEvmAddress();
    let account = (await mirror<{ account: string }>(`/api/v1/accounts/0x${evm}`))?.account;
    if (!account) {
      const rc = await (await new AccountCreateTransaction()
        .setECDSAKeyWithAlias(key)
        .setInitialBalance(new Hbar(0))
        .setAccountMemo(cur.memo)
        .execute(op())).getReceipt(op());
      account = rc.accountId!.toString();
    }
    const assoc = await new TokenAssociateTransaction().setAccountId(account).setTokenIds([USDC]).freezeWith(op()).sign(key);
    await (await assoc.execute(op())).getReceipt(op()).catch(e => {
      if (!String(e).includes("TOKEN_ALREADY_ASSOCIATED")) throw e;
    });
    await tx`UPDATE profiles SET wallet_state = 'ready', hedera_account = ${account} WHERE id = ${p.id}`;
    return { account, key };
  });
}

// ---------- facilitator fee payers ----------
let feePayerCache: { at: number; set: Set<string> } | undefined;
export async function knownFeePayers() {
  if (feePayerCache && Date.now() - feePayerCache.at < 600_000) return feePayerCache.set;
  const urls = [FACILITATOR_URL, ...(process.env.EXTRA_FACILITATOR_URLS ?? "").split(",").filter(Boolean)];
  const set = new Set<string>();
  for (const u of urls) {
    const s = await fetch(`${u}/supported`, { signal: AbortSignal.timeout(10_000) }).then(r => r.json()).catch(() => undefined);
    for (const k of s?.kinds ?? []) if (k.extra?.feePayer) set.add(k.extra.feePayer);
  }
  feePayerCache = { at: Date.now(), set };
  return set;
}

// ---------- purchases ----------
const ajv = new Ajv({ allErrors: true, strict: false });
const TX_VALID_SECONDS = 180; // Hedera valid duration is <=180s; past that an unseen tx can never land.

export const purchaseIdFor = (profileId: string, listingId: string, input: unknown, idempotencyKey?: string) =>
  sha256(canonical({ p: String(profileId), l: String(listingId), input, k: idempotencyKey ?? `t${Math.floor(Date.now() / 300_000)}` }));

async function release(id: string, state: "failed" | "released") {
  await sql.begin(async tx => {
    const [u] = await tx`UPDATE purchases SET state = ${state}, updated_at = now() WHERE id = ${id} AND state IN ('reserved','signed') RETURNING profile_id, amount`;
    if (u) await tx`UPDATE budgets SET reserved = reserved - ${u.amount} WHERE profile_id = ${u.profile_id}`;
  });
}

async function markSettled(id: string, txId: string) {
  return sql.begin(async tx => {
    const [u] = await tx`SELECT * FROM purchases WHERE id = ${id} FOR UPDATE`;
    if (u.state === "settled") return u.receipt;
    const ev = paymentEvent({ listingId: u.listing_id, txId, asset: USDC, amount: String(u.amount) });
    const receipt = {
      purchaseId: id, listingId: String(u.listing_id), amount: String(u.amount), amountUsd: toUsd(u.amount), asset: USDC,
      transactionId: txId, hashscanUrl: hashscanTx(txId), hcsEventId: ev.eventId,
    };
    await tx`UPDATE purchases SET state = 'settled', tx_id = ${txId}, receipt = ${tx.json(receipt)}, updated_at = now() WHERE id = ${id}`;
    await tx`UPDATE budgets SET reserved = reserved - ${u.amount}, spent = spent + ${u.amount} WHERE profile_id = ${u.profile_id}`;
    await enqueue(tx as any, ev);
    return receipt;
  });
}

/** Resolve a signed purchase from the mirror node: settled, failed, or still unknown. */
async function reconcile(p: any): Promise<"settled" | "failed" | "unknown"> {
  if (!p.tx_id) { await release(p.id, "released"); return "failed"; }
  const t = await getTx(p.tx_id).catch(() => undefined);
  if (t?.result === "SUCCESS") { await markSettled(p.id, p.tx_id); return "settled"; }
  if (t) { await release(p.id, "failed"); return "failed"; }
  const validStart = Number(String(p.tx_id).split(/[@-]/)[1]?.split(".")[0]);
  if (validStart && Date.now() / 1000 > validStart + TX_VALID_SECONDS + 30) { await release(p.id, "released"); return "failed"; }
  return "unknown";
}

export async function callService(p: Profile, serviceId: string, input: unknown, maxPriceUsd: number, idempotencyKey?: string) {
  const l = await getActiveListing(serviceId);
  if (!l) throw new PolicyError("not_found", `no active listing ${serviceId}`);
  const validate = ajv.compile(l.input_schema ?? {});
  if (!validate(input)) throw new PolicyError("bad_input", ajv.errorsText(validate.errors));

  const id = purchaseIdFor(p.id, l.id, input, idempotencyKey);
  const [prev] = await sql`SELECT * FROM purchases WHERE id = ${id}`;
  if (prev?.state === "settled") return { receipt: prev.receipt, replayed: true, result: null, note: "already paid; no second charge" };
  if (prev && (prev.state === "signed" || prev.state === "reserved")) {
    const s = prev.state === "reserved" ? (await release(id, "released"), "failed") : await reconcile(prev);
    if (s === "settled") {
      const [r] = await sql`SELECT receipt FROM purchases WHERE id = ${id}`;
      return { receipt: r.receipt, replayed: true, result: null, note: "earlier attempt settled; result was not recovered" };
    }
    if (s === "unknown") throw new PolicyError("in_progress", "an earlier attempt is still pending on-chain; call again shortly with the same idempotency key");
  }

  const wallet = await ensureWallet(p);
  const http = httpClientFor(wallet.account, wallet.key);
  const quote = await fetchQuote(http, l.url, l.method, input);
  const accept = checkQuote(quote, { payTo: l.pay_to, priceAtomic: BigInt(l.price_atomic) }, toAtomic(maxPriceUsd), await knownFeePayers());
  const amount = accept.amount;

  // Reserve budget and claim the purchase id atomically, before any signing.
  await sql.begin(async tx => {
    const ok = await tx`UPDATE budgets SET reserved = reserved + ${amount}
      WHERE profile_id = ${p.id} AND spent + reserved + ${amount} <= limit_atomic RETURNING 1`;
    if (!ok.length) throw new PolicyError("over_budget", `purchase of ${toUsd(amount)} USD exceeds remaining budget`);
    const claimed = await tx`INSERT INTO purchases (id, profile_id, listing_id, amount, state) VALUES (${id}, ${p.id}, ${l.id}, ${amount}, 'reserved')
      ON CONFLICT (id) DO UPDATE SET state = 'reserved', amount = EXCLUDED.amount, tx_id = NULL, updated_at = now()
      WHERE purchases.state IN ('failed','released') RETURNING 1`;
    if (!claimed.length) throw new PolicyError("in_progress", "same purchase is already in progress");
  });

  let txId: string;
  let signed;
  try {
    signed = await signQuote(http, quote, accept);
    txId = checkSigned(signed, wallet.account, accept);
  } catch (e) { await release(id, "failed"); throw e; }
  await sql`UPDATE purchases SET state = 'signed', tx_id = ${txId}, updated_at = now() WHERE id = ${id}`;

  let r;
  try { r = await sendSigned(http, l.url, l.method, input, signed); }
  catch {
    const s = await reconcile({ id, tx_id: txId });
    if (s === "settled") return { receipt: (await sql`SELECT receipt FROM purchases WHERE id = ${id}`)[0].receipt, replayed: false, result: null, note: "paid; response lost in transit" };
    throw new PolicyError("in_progress", "payment outcome unknown; call again with the same idempotency key (it will not pay twice)");
  }

  if (r.status === 200 && r.settle?.success) {
    return { receipt: await markSettled(id, r.settle.transaction || txId), replayed: false, result: r.result };
  }
  if (r.status === 200) { // delivered but settlement status unclear (e.g. settlement_pending): ask the mirror
    await new Promise(res => setTimeout(res, 4000));
    const s = await reconcile({ id, tx_id: txId });
    if (s === "settled") return { receipt: (await sql`SELECT receipt FROM purchases WHERE id = ${id}`)[0].receipt, replayed: false, result: r.result };
  }
  if ((await sql`SELECT state FROM purchases WHERE id = ${id}`)[0].state === "signed") await release(id, "failed");
  throw new PolicyError("not_delivered", `route answered HTTP ${r.status}; not charged. ${JSON.stringify(r.result).slice(0, 300)}`);
}

export async function walletStatus(p: Profile) {
  const w = await ensureWallet(p);
  const [b] = await sql`SELECT * FROM budgets WHERE profile_id = ${p.id}`;
  return {
    agentId: `h402:profile:${p.id}`, accountId: w.account, network: "hedera:testnet", asset: USDC,
    balanceUsd: toUsd(await tokenBalance(w.account, USDC).catch(() => 0n)),
    budget: { limitUsd: toUsd(b.limit_atomic), spentUsd: toUsd(b.spent), reservedUsd: toUsd(b.reserved) },
    fund: `Send testnet USDC (${USDC}) to ${w.account}; faucet: https://faucet.circle.com (Hedera Testnet)`,
    hashscan: `https://hashscan.io/testnet/account/${w.account}`,
    dashboard: `${process.env.PUBLIC_URL ?? "http://localhost:4000"}/`,
  };
}
