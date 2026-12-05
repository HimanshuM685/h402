// Shared by the ens:* scripts: Sepolia wallets from env keys, a sender for ens-cli calldata, and PermissionedResolver calls.
// Keys never leave this process and are never printed.
import { execFileSync } from "node:child_process";
import { type Hex, createWalletClient, encodeFunctionData, http, parseAbi } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { PrivateKey } from "@hiero-ledger/sdk";
import { dnsEncode, ensChain, ensClient, liveReaders } from "../packages/shared/src/ens.ts";

/** A Sepolia wallet for the key in env var `keyEnv`. Hedera ECDSA keys (DER or raw hex) work too: same secp256k1 key. */
export function rawKey(keyEnv: string): Hex {
  const raw = process.env[keyEnv];
  if (!raw) throw new Error(`${keyEnv} is not set`);
  return `0x${/^(0x)?[0-9a-f]{64}$/i.test(raw) ? raw.replace(/^0x/, "") : PrivateKey.fromStringECDSA(raw).toStringRaw()}`;
}

export function walletFrom(keyEnv: string) {
  const account = privateKeyToAccount(rawKey(keyEnv));
  return createWalletClient({ account, chain: ensChain(), transport: http(process.env.SEPOLIA_RPC_URL || undefined) });
}
export type Wallet = ReturnType<typeof walletFrom>;

/** Send one { to, data, value } and wait for it. Prints the hash; throws on revert. */
export async function send(w: Wallet, tx: { to: string; data?: string; value?: string | number | bigint }, label = "tx") {
  const hash = await w.sendTransaction({ to: tx.to as Hex, data: (tx.data ?? "0x") as Hex, value: BigInt(tx.value ?? 0), chain: w.chain, account: w.account! });
  console.log(`${label}: ${hash}`);
  const r = await ensClient().waitForTransactionReceipt({ hash });
  if (r.status !== "success") throw new Error(`${label} reverted: ${hash}`);
  return r;
}

/** Run ens-cli (ENS_CLI, default `ens`) with --json and parse its output. */
export function ensCli(...args: string[]): any {
  const [cmd, ...pre] = (process.env.ENS_CLI || "ens").split(" ");
  const out = execFileSync(cmd, [...pre, ...args, "--chain", ensChain().name.toLowerCase(), "--json"], { encoding: "utf8", env: { ...process.env, ETH_RPC_URL: process.env.SEPOLIA_RPC_URL ?? "" } });
  return JSON.parse(out.slice(out.indexOf("{")));
}

export const resolverAbi = parseAbi([
  "function setAddress(bytes name, uint256 coinType, bytes addressBytes)",
  "function setText(bytes name, string key, string value)",
  "function setData(bytes name, string key, bytes value)",
  "function multicall(bytes[] calls) returns (bytes[])",
  "function grantSetterRoles(bytes setter, address account) returns (bool)",
]);

export type RecordWrite = { type: "addr"; coinType: number; address: string } | { type: "text"; key: string; value: string } | { type: "data"; key: string; value: Hex };

export function encodeWrite(name: string, w: RecordWrite): Hex {
  const n = dnsEncode(name);
  if (w.type === "addr") return encodeFunctionData({ abi: resolverAbi, functionName: "setAddress", args: [n, BigInt(w.coinType), w.address as Hex] });
  if (w.type === "text") return encodeFunctionData({ abi: resolverAbi, functionName: "setText", args: [n, w.key, w.value] });
  return encodeFunctionData({ abi: resolverAbi, functionName: "setData", args: [n, w.key, w.value] });
}

/** The setter template grantSetterRoles decodes: only the selector and the key matter. */
export const textSetter = (key: string) => encodeFunctionData({ abi: resolverAbi, functionName: "setText", args: ["0x", key, ""] });

/** Would `from` be allowed to set text `key` on `name`? (simulated, nothing sent) */
export async function canSetText(resolver: Hex, from: Hex, name: string, key: string) {
  try {
    await ensClient().simulateContract({ address: resolver, abi: resolverAbi, functionName: "setText", args: [dnsEncode(name), key, "probe"], account: from });
    return true;
  } catch { return false; }
}

export const sameAddr = (a?: string | null, b?: string | null) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
export const resolverOf = async (name: string) => { try { return await ensClient().getEnsResolver({ name }) as Hex; } catch { return null; } };

/** Resolver proxy for the operator; `salt` undefined = the canonical (shared) OwnedResolver. */
export async function ensureResolver(op: Wallet, salt?: string): Promise<Hex> {
  const A = op.account.address;
  const out = ensCli("resolver", "deploy", A, ...(salt ? ["--salt", salt] : []), "--admin", A);
  if (!out.resolver) throw new Error(`ens-cli did not return the resolver address: ${JSON.stringify(out)}`);
  if (!out.alreadyDeployed) await send(op, out, `resolver deploy (salt ${salt ?? "canonical"})`);
  return out.resolver;
}

export async function ensureName(op: Wallet, name: string, resolver: Hex) {
  const A = op.account.address;
  const current = await resolverOf(name);
  if (sameAddr(current, resolver)) return console.log(`${name}: exists on ${resolver}`);
  if (current) await send(op, ensCli("resolver", "set", name, "--resolver", resolver), `${name} resolver set`);
  else await send(op, ensCli("subname", "create", name, "--owner", A, "--resolver", resolver), `${name} create`);
}

/** Write only the records that differ from what resolves today, in one multicall. */
export async function writeRecords(op: Wallet, name: string, resolver: Hex, writes: RecordWrite[]) {
  const todo: RecordWrite[] = [];
  for (const w of writes) {
    const now = w.type === "addr" ? await liveReaders.addr(name, w.coinType).catch(() => null)
      : w.type === "text" ? await liveReaders.text(name, w.key).catch(() => null) : await liveReaders.data(name, w.key);
    const want = w.type === "addr" ? w.address : w.value;
    if (!(w.type === "addr" ? sameAddr(now, want) : now === want)) todo.push(w);
  }
  if (!todo.length) return console.log(`${name}: records up to date`);
  console.log(`${name}: writing ${todo.map(w => w.type === "addr" ? `addr(${w.coinType})` : w.key).join(", ")}`);
  await send(op, { to: resolver, data: encodeFunctionData({ abi: resolverAbi, functionName: "multicall", args: [todo.map(w => encodeWrite(name, w))] }) }, `${name} records`);
}

