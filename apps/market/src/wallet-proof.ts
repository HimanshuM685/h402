import { proto } from "@hiero-ledger/proto";
import { PublicKey } from "@hiero-ledger/sdk";
import { mirror } from "../../../packages/shared/src/mirror.ts";
import { NETWORK } from "../../../packages/shared/src/pins.ts";

export const accountPattern = /^0\.0\.[1-9]\d{0,18}$/;

export function walletChallenge(origin: string, id: string, account: string, expires: Date, callback?: string) {
  const target = callback ? new URL(callback) : undefined;
  const authorize = target && (target.origin === "null" ? `${target.protocol}//${target.host}` : target.origin);
  return [
    "Sign in to h402",
    `Site: ${origin}`,
    `Account: ${NETWORK}:${account}`,
    `Authorize: ${authorize ?? "h402 agent settings"}`,
    `Request: ${id}`,
    `Expires: ${expires.toISOString()}`,
    "This signature connects your account. It does not move funds.",
  ].join("\n");
}

type AccountKey = { _type: string; key: string };

export function verifyWalletMessage(key: AccountKey, message: string, signatureMap: string): boolean {
  try {
    const bytes = Buffer.from(`\x19Hedera Signed Message:\n${Buffer.byteLength(message)}${message}`);
    const signatures = proto.SignatureMap.decode(Buffer.from(signatureMap, "base64")).sigPair ?? [];
    if (key._type === "ED25519") {
      const publicKey = PublicKey.fromStringED25519(key.key);
      return signatures.some(pair => pair.ed25519?.length === 64 && publicKey.verify(bytes, pair.ed25519));
    }
    if (key._type === "ECDSA_SECP256K1") {
      const publicKey = PublicKey.fromStringECDSA(key.key);
      return signatures.some(pair => pair.ECDSASecp256k1?.length === 64 && publicKey.verify(bytes, pair.ECDSASecp256k1));
    }
    return false;
  } catch {
    return false;
  }
}

export async function verifyHederaAccount(account: string, message: string, signatureMap: string) {
  const info = await mirror<{ account: string; deleted: boolean; key?: AccountKey }>(`/api/v1/accounts/${account}`);
  return !!(info?.account === account && !info.deleted && info.key && verifyWalletMessage(info.key, message, signatureMap));
}
