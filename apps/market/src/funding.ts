import { randomUUID } from "node:crypto";
import { Client, Hbar, TransactionId, TransferTransaction, type Transaction } from "@hiero-ledger/sdk";
import { z } from "zod";
import { sql } from "../../../packages/shared/src/db.ts";
import { getTx, mirror } from "../../../packages/shared/src/mirror.ts";
import { NETWORK, PUBLIC_URL, USDC, USDC_DECIMALS, hashscanTx } from "../../../packages/shared/src/pins.ts";
import { PolicyError } from "./policy.ts";
import { ensureWallet, signFundingAssociation, walletIssuer, type Profile } from "./signer.ts";
import { accountPattern } from "./wallet-proof.ts";

const duration = 120; // Hedera transaction validity in seconds
const testnet = Client.forTestnet();
export const fundingInput = {
  amount: z.string().max(275).regex(/^(0|[1-9]\d{0,18})(\.\d{1,255})?$/),
  token: z.string().trim().max(28).refine(value => /^(HBAR|USDC)$/i.test(value) || accountPattern.test(value)),
};
export const fundingSchema = z.object(fundingInput);

type Prepared = { transactionId: string; transactionList: string; validUntil: number };
type Funding = {
  id: string; profile_id: string; source_account: string; agent_account: string; token: string; symbol: string;
  amount: string; amount_atomic: string; expires_at: Date; association: Prepared | null; transfer: Prepared | null;
};

async function assetFor(asset: string) {
  const shorthand = asset.toUpperCase();
  if (shorthand === "HBAR") return { id: "HBAR", symbol: "HBAR", decimals: 8 };
  if (shorthand === "USDC" || asset === USDC) return { id: USDC, symbol: "USDC", decimals: USDC_DECIMALS };
  const info = await mirror<{ token_id: string; symbol: string; type: string; decimals: string; deleted: boolean; pause_status: string }>(
    `/api/v1/tokens/${asset}`,
  );
  if (!info || info.token_id !== asset || info.deleted || info.type !== "FUNGIBLE_COMMON" || info.pause_status === "PAUSED") {
    throw new PolicyError("bad_input", "Choose an active fungible token on Hedera testnet.");
  }
  const decimals = Number(info.decimals);
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 255) throw new PolicyError("bad_input", "Invalid token decimals.");
  return { id: asset, symbol: info.symbol.slice(0, 64) || asset, decimals };
}

export function fundingAtomic(amount: string, decimals: number) {
  const [whole, fraction = ""] = amount.split(".");
  if (!fundingInput.amount.safeParse(amount).success || fraction.length > decimals) {
    throw new PolicyError("bad_input", `Enter an amount with at most ${decimals} decimal places for this asset.`);
  }
  const atomic = BigInt(whole + fraction.padEnd(decimals, "0"));
  if (atomic <= 0n || atomic > 9223372036854775807n) throw new PolicyError("bad_input", "The transfer amount is out of range.");
  return atomic;
}

export async function requestFunding(profile: Profile, amount: string, token: string) {
  if (profile.issuer !== walletIssuer) throw new PolicyError("wallet_login_required", "Connect a Hedera testnet wallet before requesting funding.");
  const [asset, owners] = await Promise.all([
    assetFor(token),
    sql`SELECT account FROM wallet_identities WHERE profile_id = ${profile.id} LIMIT 2`,
  ]);
  if (owners.length !== 1) throw new PolicyError("wallet_login_required", "Sign in with the wallet that will fund this agent.");
  const source: string = owners[0].account.slice(NETWORK.length + 1);
  if (owners[0].account !== `${NETWORK}:${source}` || !accountPattern.test(source)) {
    throw new PolicyError("wallet_login_required", "A linked Hedera testnet account is required.");
  }
  const atomic = fundingAtomic(amount, asset.decimals);
  const account = profile.hedera_account ?? (await ensureWallet(profile)).account;
  if (source === account) throw new PolicyError("bad_input", "The funding and agent accounts must be different.");
  const [row] = await sql<Funding[]>`INSERT INTO wallet_funding_requests
    (id, profile_id, source_account, agent_account, token, symbol, amount, amount_atomic, expires_at)
    VALUES (${randomUUID()}, ${profile.id}, ${source}, ${account}, ${asset.id}, ${asset.symbol}, ${amount},
      ${atomic.toString()}, now() + interval '15 minutes') RETURNING *`;
  const url = new URL("/agent", PUBLIC_URL);
  url.searchParams.set("fund", row.id);
  url.hash = "fund-wallet";
  return {
    requestId: row.id, agentAccount: account, amount, token: asset.id, symbol: asset.symbol, network: NETWORK,
    approvalUrl: url.href, expiresAt: row.expires_at,
    status: "awaiting_owner_approval",
  };
}

async function lookup(profile: Profile, id: string) {
  const [row] = await sql<Funding[]>`SELECT * FROM wallet_funding_requests WHERE id = ${id} AND profile_id = ${profile.id}`;
  return row;
}

export async function fundingStatus(profile: Profile, id: string) {
  const row = await lookup(profile, id);
  if (!row) return;
  const record = row.transfer ? await getTx(row.transfer.transactionId) : undefined;
  const status = record ? (record.result === "SUCCESS" ? "confirmed" : "failed") :
    (row.transfer?.validUntil ?? row.expires_at.getTime()) <= Date.now() ? "expired" :
    row.transfer ? "awaiting_wallet_or_network" : "awaiting_owner_approval";
  return {
    requestId: row.id, sourceAccount: row.source_account, agentAccount: row.agent_account,
    amount: row.amount, token: row.token, symbol: row.symbol, status,
    hashscanUrl: row.transfer ? hashscanTx(row.transfer.transactionId) : null,
  };
}

export function buildFundingTransfer(source: string, recipient: string, token: string, atomic: bigint) {
  const tx = new TransferTransaction().setTransactionId(TransactionId.generate(source))
    .setTransactionValidDuration(duration).setMaxTransactionFee(new Hbar(2));
  if (token === "HBAR") {
    tx.addHbarTransfer(source, Hbar.fromTinybars((-atomic).toString())).addHbarTransfer(recipient, Hbar.fromTinybars(atomic.toString()));
  } else {
    tx.addTokenTransfer(token, source, -atomic).addTokenTransfer(token, recipient, atomic);
  }
  return tx.freezeWith(testnet);
}

function prepared(tx: Transaction): Prepared {
  const validStart = tx.transactionId!.validStart!;
  return {
    transactionId: tx.transactionId!.toString(),
    transactionList: Buffer.from(tx.toBytes()).toString("base64"),
    validUntil: (Number(validStart.seconds) + duration) * 1000 + Number(validStart.nanos) / 1_000_000,
  };
}

export async function prepareFunding(profile: Profile, id: string) {
  const row = await lookup(profile, id);
  if (!row) return;
  if (row.agent_account !== profile.hedera_account) throw new PolicyError("wallet_changed", "Create a new funding request for your current agent wallet.");
  if (row.expires_at.getTime() <= Date.now()) throw new PolicyError("funding_expired", "This funding request has expired.");
  if (row.transfer) {
    const record = await getTx(row.transfer.transactionId);
    if (record) throw new PolicyError("funding_complete", "Check the recorded transaction before creating another funding request.");
    if (row.transfer.validUntil <= Date.now()) throw new PolicyError("funding_expired", "The prepared transfer expired. Check its status before starting again.");
    return { kind: "transfer", ...row.transfer };
  }

  if (row.token !== "HBAR" && row.token !== USDC) {
    const relationships = await mirror<{ tokens: { token_id: string }[] }>(
      `/api/v1/accounts/${row.agent_account}/tokens?token.id=${row.token}`,
    );
    if (!relationships?.tokens.some(entry => entry.token_id === row.token)) {
      const existing = row.association;
      const record = existing && await getTx(existing.transactionId);
      if (record?.result !== "SUCCESS") {
        if (record || (existing && existing.validUntil <= Date.now())) {
          throw new PolicyError("association_incomplete", "The token association did not complete. Check HashPack before creating a new request.");
        }
        if (existing) return { kind: "association", ...existing };
        const association = prepared(await signFundingAssociation(profile, row.source_account, row.token));
        const [saved] = await sql<{ association: Prepared }[]>`UPDATE wallet_funding_requests
          SET association = coalesce(association, ${sql.json(association)})
          WHERE id = ${id} AND expires_at > now() RETURNING association`;
        if (!saved) throw new PolicyError("funding_expired", "This funding request has expired.");
        return { kind: "association", ...saved.association };
      }
    }
  }
  const transfer = prepared(buildFundingTransfer(row.source_account, row.agent_account, row.token, BigInt(row.amount_atomic)));
  const [saved] = await sql<{ transfer: Prepared }[]>`UPDATE wallet_funding_requests
    SET transfer = coalesce(transfer, ${sql.json(transfer)}) WHERE id = ${id} AND expires_at > now() RETURNING transfer`;
  if (!saved) throw new PolicyError("funding_expired", "This funding request has expired.");
  return { kind: "transfer", ...saved.transfer };
}
