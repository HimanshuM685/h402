// Make your h402 ENS name Verified: sign ENSIP-28 consent with your payee account's key. The key never leaves this machine.
//   MERCHANT_TOKEN=<from POST /merchants> HEDERA_KEY=<payee ECDSA key> pnpm ens:consent [--renew]
// Consent lasts 90 days. Run it again to renew: it re-signs when fewer than 30 days are left, or always with --renew.
import { privateKeyToAccount } from "viem/accounts";
import { HEDERA_EVM_CHAIN } from "../packages/shared/src/ens.ts";
import { consentTypedData } from "../packages/shared/src/ensip28.ts";
import { rawKey } from "../packages/shared/src/ens-tx.ts";

const api = process.env.H402_API ?? "https://api.h402.007575.xyz";
const token = process.env.MERCHANT_TOKEN;
if (!token || !process.env.HEDERA_KEY) throw new Error("usage: MERCHANT_TOKEN=… HEDERA_KEY=<payee ECDSA key> pnpm ens:consent");
const call = async (path: string, body?: unknown) => {
  const r = await fetch(api + path, { method: body ? "POST" : "GET", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const json = await r.json();
  if (!r.ok) throw new Error(json.error ?? `HTTP ${r.status}`);
  return json;
};

const info = await call("/merchant/ens");
if (!info.name || !info.alias) throw new Error(info.message ?? "no ENS name to sign for yet");
const left = info.consentExpiresAt ? info.consentExpiresAt * 1000 - Date.now() : 0;
if (info.verified && left > 30 * 86_400_000 && !process.argv.includes("--renew")) {
  console.log(`${info.name} is Verified until ${new Date(info.consentExpiresAt * 1000).toISOString().slice(0, 10)}. Run again within 30 days of that, or pass --renew.`);
  process.exit(0);
}
const signer = privateKeyToAccount(rawKey("HEDERA_KEY"));
if (signer.address.toLowerCase() !== info.alias) throw new Error(`HEDERA_KEY is ${signer.address}, but ${info.name} pays ${info.accountId} (alias ${info.alias})`);
const signature = await signer.signTypedData(consentTypedData(info.name, HEDERA_EVM_CHAIN, info.alias, BigInt(info.expiresAt), info.recordsChainId));
const saved = await call("/merchant/ens/consent", { signature, expiresAt: info.expiresAt });
console.log(`${saved.name}: consent published, valid until ${new Date(saved.expiresAt * 1000).toISOString().slice(0, 10)}. Agents can now pay it by name.`);
