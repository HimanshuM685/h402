// ENSIP-28: a name lists accounts it operates; each account consents with an EIP-712 signature.
// Records: data accounts[<chainId>] = abi.encode(address[]...), data accounts[<chainId>][0x<addr>] = abi.encode(uint256 expiresAt, bytes sig).
import { type Hex, decodeAbiParameters, encodeAbiParameters, getAddress, hashTypedData, namehash, recoverTypedDataAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";

export const TWO_YEARS = 2 * 365 * 24 * 3600;

export const consentTypedData = (name: string, accountChainId: number, account: string, expiresAt: bigint, recordsChainId: number) => ({
  domain: { name: "ENS Name Owned Accounts", version: "1", chainId: recordsChainId },
  types: { Consent: [
    { name: "node", type: "bytes32" }, { name: "accountChainId", type: "uint256" },
    { name: "account", type: "address" }, { name: "expiresAt", type: "uint256" },
  ] },
  primaryType: "Consent" as const,
  message: { node: namehash(name), accountChainId: BigInt(accountChainId), account: getAddress(account), expiresAt },
});

export const consentDigest = (...a: Parameters<typeof consentTypedData>) => hashTypedData(consentTypedData(...a));

/** Signs with the account's own secp256k1 key (a Hedera ECDSA key's alias is that key's Ethereum address). */
export async function signConsent(privateKey: Hex, name: string, accountChainId: number, expiresAt: bigint, recordsChainId: number) {
  const signer = privateKeyToAccount(privateKey);
  const signature = await signer.signTypedData(consentTypedData(name, accountChainId, signer.address, expiresAt, recordsChainId));
  return { account: signer.address, proof: encodeAbiParameters([{ type: "uint256" }, { type: "bytes" }], [expiresAt, signature]) };
}

export const accountsKey = (chainId: number) => `accounts[${chainId}]`;
export const proofKey = (chainId: number, account: string) => `accounts[${chainId}][${account.toLowerCase()}]`;
export const encodeAccounts = (accounts: string[]) =>
  encodeAbiParameters(accounts.map(() => ({ type: "address" })), accounts.map(a => getAddress(a)));
/** accounts[<chainId>] is abi.encode(a1, a2, ...): a sequence of 32-byte address words. */
export const decodeAccounts = (data: Hex): Hex[] =>
  data.length < 66 || (data.length - 2) % 64 ? [] : (data.slice(2).match(/.{64}/g) ?? []).map(w => getAddress(`0x${w.slice(24)}`));

export type Consent = "valid" | "expired" | "missing" | "bad-signature" | "contract-unsupported";

/**
 * Verify one proof. Accounts with code would need ERC-1271 (not supported here); otherwise ecrecover.
 * `hasCode` asks the account's own chain (Hedera JSON-RPC for chain 296).
 */
export async function verifyConsent(o: { name: string; accountChainId: number; account: string; proof: Hex | null | undefined;
  recordsChainId: number; hasCode: (account: string) => Promise<boolean>; now?: number }): Promise<{ consent: Consent; expiresAt?: number }> {
  if (!o.proof || o.proof === "0x") return { consent: "missing" };
  let expiresAt: bigint, signature: Hex;
  try { [expiresAt, signature] = decodeAbiParameters([{ type: "uint256" }, { type: "bytes" }], o.proof); }
  catch { return { consent: "bad-signature" }; }
  const now = BigInt(o.now ?? Math.floor(Date.now() / 1000));
  if (expiresAt === 0n || expiresAt <= now || expiresAt > now + BigInt(TWO_YEARS)) return { consent: "expired", expiresAt: Number(expiresAt) };
  if (await o.hasCode(o.account)) return { consent: "contract-unsupported", expiresAt: Number(expiresAt) };
  try {
    const signer = await recoverTypedDataAddress({ ...consentTypedData(o.name, o.accountChainId, o.account, expiresAt, o.recordsChainId), signature });
    return { consent: signer === getAddress(o.account) ? "valid" : "bad-signature", expiresAt: Number(expiresAt) };
  } catch { return { consent: "bad-signature", expiresAt: Number(expiresAt) }; }
}
