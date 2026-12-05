// Merchant side of ENSIP-28 consent: fetch what to sign from the market, sign it locally with the payee key, post it.
// Used by `pnpm ens:consent` and `pnpm merchant ens consent`. The key never leaves this process.
import { privateKeyToAccount } from "viem/accounts";
import { HEDERA_EVM_CHAIN } from "./ens.ts";
import { consentTypedData } from "./ensip28.ts";
import { rawKey } from "./ens-tx.ts";

export function merchantApi(api: string, token: string) {
  return async (path: string, body?: unknown) => {
    const r = await fetch(api + path, { method: body === undefined ? "GET" : "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    const json = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(json.error ?? `HTTP ${r.status}`);
    return json;
  };
}

/** Sign and publish consent. Skips when it is still valid for more than 30 days, unless `renew`. Returns a message. */
export async function publishConsent(api: string, token: string, keyEnv = "HEDERA_KEY", renew = false) {
  const call = merchantApi(api, token);
  const info = await call("/merchant/ens");
  if (!info.name || !info.alias) throw new Error(info.message ?? "no ENS name to sign for yet");
  const left = info.consentExpiresAt ? info.consentExpiresAt * 1000 - Date.now() : 0;
  if (info.verified && left > 30 * 86_400_000 && !renew) {
    return `${info.name} is Verified until ${new Date(info.consentExpiresAt * 1000).toISOString().slice(0, 10)}. Run again within 30 days of that, or pass --renew.`;
  }
  const signer = privateKeyToAccount(rawKey(keyEnv));
  if (signer.address.toLowerCase() !== info.alias) throw new Error(`${keyEnv} is ${signer.address}, but ${info.name} pays ${info.accountId} (alias ${info.alias})`);
  const signature = await signer.signTypedData(consentTypedData(info.name, HEDERA_EVM_CHAIN, info.alias, BigInt(info.expiresAt), info.recordsChainId));
  const saved = await call("/merchant/ens/consent", { signature, expiresAt: info.expiresAt });
  return `${saved.name}: consent published, valid until ${new Date(saved.expiresAt * 1000).toISOString().slice(0, 10)}. Agents can now pay it by name.`;
}
