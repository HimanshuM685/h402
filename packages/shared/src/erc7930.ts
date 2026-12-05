// ERC-7930 v1 interoperable addresses, EVM (eip155) chains only. Used by ENSIP-31 payment-preference and the ENSIP-25
// agent-registration key. Hedera has no CAIP-350 profile yet, so Hedera testnet is written as its EVM chain, eip155:296.
import { type Hex, getAddress, isAddress, isHex, numberToHex } from "viem";

const VERSION = "0001", EIP155 = "0000";

/** One entry: version, chain type, chain reference (minimal big-endian), address (empty = the chain's native asset). */
export function encodeEntry(chainId: number | bigint, address?: string): Hex {
  const ref = numberToHex(BigInt(chainId)).slice(2);
  const refHex = ref.length % 2 ? "0" + ref : ref;
  const addr = address ? getAddress(address).slice(2).toLowerCase() : "";
  return `0x${VERSION}${EIP155}${byte(refHex.length / 2)}${refHex}${byte(addr.length / 2)}${addr}`;
}
const byte = (n: number) => n.toString(16).padStart(2, "0");

export type Entry = { chainId: number; address: Hex | null };

/** Entries concatenated with no delimiter. Any malformed entry voids the whole record (ENSIP-31): returns null. */
export function parseEntries(hex: string): Entry[] | null {
  if (!isHex(hex) || hex.length % 2) return null;
  const b = Buffer.from(hex.slice(2), "hex");
  const out: Entry[] = [];
  let i = 0;
  while (i < b.length) {
    if (i + 5 > b.length || b.readUInt16BE(i) !== 1 || b.readUInt16BE(i + 2) !== 0) return null;
    const refLen = b[i + 4];
    if (refLen < 1 || refLen > 32 || i + 5 + refLen + 1 > b.length) return null;
    const chainId = Number(BigInt("0x" + b.subarray(i + 5, i + 5 + refLen).toString("hex")));
    const addrLen = b[i + 5 + refLen];
    const start = i + 6 + refLen;
    if ((addrLen !== 0 && addrLen !== 20) || start + addrLen > b.length) return null;
    out.push({ chainId, address: addrLen ? `0x${b.subarray(start, start + addrLen).toString("hex")}` : null });
    i = start + addrLen;
  }
  return out.length ? out : null;
}

/** ENSIP-25 text key: agent-registration[<ERC-7930 registry>][<agentId>]. */
export function registryKey(chainId: number, registry: string, agentId: string | number | bigint) {
  const id = String(agentId);
  if (!isAddress(registry) || /[[\]]/.test(id) || !id) throw new Error("bad registry or agent id");
  return `agent-registration[${encodeEntry(chainId, registry)}][${id}]`;
}

/** Hedera token id 0.0.N as its long-zero EVM address. */
export const hederaLongZero = (id: string) => {
  const m = id.match(/^0\.0\.(\d+)$/);
  if (!m) throw new Error(`not a Hedera entity id: ${id}`);
  return getAddress(`0x${BigInt(m[1]).toString(16).padStart(40, "0")}`);
};
