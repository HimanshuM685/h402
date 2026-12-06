// Shared by the ens:* scripts: Sepolia wallets from env keys, a transaction sender, ENSv2 registry and resolver calls.
// Keys never leave this process and are never printed.
import { type Hex, concat, createWalletClient, encodeAbiParameters, encodeFunctionData, getContractAddress, http, keccak256, labelhash, namehash, parseAbi, stringToHex, zeroAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { PrivateKey } from "@hiero-ledger/sdk";
import { dnsEncode, ensChain, ensClient, liveReaders } from "./ens.ts";

/** h402's own agent names: label -> the Hedera account and key env vars, and the resolver salt. One list for every ens:* script. */
export const ENS_AGENTS = new Map([
  ["report", { idEnv: "REPORT_ID", keyEnv: "REPORT_KEY", salt: "1" }],
  ["supplier", { idEnv: "SUPPLIER_ID", keyEnv: "SUPPLIER_KEY", salt: "2" }],
  ["quote", { idEnv: "QUOTE_ID", keyEnv: "QUOTE_KEY", salt: "3" }],
]);
export const ENS_AGENT_LABELS = [...ENS_AGENTS.keys()].join("|");

/** A Sepolia wallet key from env var `keyEnv`. Hedera ECDSA keys (DER or raw hex) work too: same secp256k1 key. */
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

// ENSv2 structure, called directly (same calls ens-cli builds; github.com/ensdomains/ens-cli src/lib/v2.ts).
// Sepolia defaults from docs.ens.domains/ens-deployments; override if ENS redeploys.
const FACTORY = (process.env.ENS_RESOLVER_FACTORY || "0xDa70306C98E97eCe36F997a21368e53298572991") as Hex;
const RESOLVER_IMPL = (process.env.ENS_RESOLVER_IMPL || "0x115eb53F0c60696633855F90b138178Fb40b2b2C") as Hex;
const USER_REGISTRY_IMPL = (process.env.ENS_USER_REGISTRY_IMPL || "0x9BD8a88719068D09ecee662f36C0E3856708366a") as Hex;
const ALL_ROLES = BigInt("0x" + "1".repeat(64)); // EAC: every role, granted to the operator as admin
// Roles a subname owner gets (ens-cli V2_DEFAULT_OWNER_ROLE_BITMAP): unregister, renew, set subregistry/resolver + their admins, transfer admin.
const OWNER_ROLES = [12n, 16n, 20n, 24n].reduce((a, b) => a | (1n << b) | ((1n << b) << 128n), 0n) | ((1n << 28n) << 128n);

const factoryAbi = parseAbi(["function proxyLogic() view returns (address)", "function deployProxy(address implementation, uint256 salt, bytes data) returns (address)"]);
const initAbi = parseAbi([
  "function initialize((address account, uint256 roleBitmap)[] grants, bytes[] calls)",
]);
const userRegistryInitAbi = parseAbi(["function initialize((address account, uint256 roleBitmap)[] grants)"]);
const registryAbi = parseAbi([
  "function getState(uint256 anyId) view returns ((uint8 status, uint64 expiry, address latestOwner, uint256 tokenId, uint256 resource))",
  "function getSubregistry(string label) view returns (address)",
  "function register(string label, address owner, address registry, address resolver, uint256 roleBitmap, uint64 expires) returns (uint256 tokenId)",
  "function setResolver(uint256 anyId, address resolver)",
  "function setSubregistry(uint256 tokenId, address registry)",
]);
const REGISTERED = 2;

async function ethRegistry(): Promise<Hex> {
  const ur = (process.env.ENS_UNIVERSAL_RESOLVER || ensChain().contracts.ensUniversalResolver.address) as Hex;
  const root = await ensClient().readContract({ address: ur, abi: parseAbi(["function ROOT_REGISTRY() view returns (address)"]), functionName: "ROOT_REGISTRY" }) as Hex;
  return ensClient().readContract({ address: root, abi: registryAbi, functionName: "getSubregistry", args: ["eth"] }) as Promise<Hex>;
}
/** Registry that holds `name`'s label (the .eth registry for a 2LD, else the parent's subregistry). */
async function parentRegistry(name: string): Promise<Hex> {
  const labels = name.split(".");
  if (labels.at(-1) !== "eth") throw new Error(`only .eth names: ${name}`);
  let reg = await ethRegistry();
  for (const label of labels.slice(1, -1).reverse()) {
    reg = await ensClient().readContract({ address: reg, abi: registryAbi, functionName: "getSubregistry", args: [label] }) as Hex;
    if (sameAddr(reg, zeroAddress)) throw new Error(`${labels.slice(labels.indexOf(label)).join(".")} has no subregistry yet`);
  }
  return reg;
}
const stateOf = async (reg: Hex, label: string) =>
  ensClient().readContract({ address: reg, abi: registryAbi, functionName: "getState", args: [BigInt(labelhash(label))] }) as Promise<{ status: number; expiry: bigint; tokenId: bigint }>;
/** True when `name` is already registered on chain (by anyone). False also when its parent has no subregistry yet. */
/** Whether `name` is registered. Throws when the chain cannot be read: an RPC outage must never make a name look free. */
export async function isRegistered(name: string) {
  return (await stateOf(await parentRegistry(name), name.split(".")[0])).status === REGISTERED;
}
const hasCode = async (a: Hex) => ((await ensClient().getCode({ address: a })) ?? "0x") !== "0x";

/** CREATE2 address of a VerifiableFactory proxy deployed by `deployer` with `salt`. */
export async function proxyAddress(deployer: Hex, salt: bigint) {
  const logic = await ensClient().readContract({ address: FACTORY, abi: factoryAbi, functionName: "proxyLogic" }) as Hex;
  const outer = keccak256(encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [deployer, salt]));
  const bytecode = concat(["0x3d604d80600a3d3981f3363d3d373d3d3d363d73", logic, "0x5af43d82803e903d91602b57fd5bf3", outer]);
  return getContractAddress({ bytecode, from: FACTORY, opcode: "CREATE2", salt: outer });
}
const saltFor = (kind: string, x: Hex) => BigInt(keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: x.length === 42 ? "address" : "bytes32" }, { type: "uint256" }], [keccak256(stringToHex(kind)), x, 0n])));

/** The parent's UserRegistry (where subnames live): deploy and attach it if missing. */
export async function ensureSubregistry(op: Wallet, parent: string): Promise<Hex> {
  const A = op.account.address, label = parent.split(".")[0];
  const reg = await parentRegistry(parent);
  const existing = await ensClient().readContract({ address: reg, abi: registryAbi, functionName: "getSubregistry", args: [label] }) as Hex;
  if (!sameAddr(existing, zeroAddress)) { console.log(`${parent}: subregistry ${existing}`); return existing; }
  const salt = saltFor("UserRegistry", namehash(parent));
  const sub = await proxyAddress(A, salt);
  if (!(await hasCode(sub))) {
    const init = encodeFunctionData({ abi: userRegistryInitAbi, functionName: "initialize", args: [[{ account: A, roleBitmap: ALL_ROLES }]] });
    await send(op, { to: FACTORY, data: encodeFunctionData({ abi: factoryAbi, functionName: "deployProxy", args: [USER_REGISTRY_IMPL, salt, init] }) }, `${parent} subregistry deploy`);
  }
  const { status, tokenId } = await stateOf(reg, label);
  if (status !== REGISTERED) throw new Error(`${parent} is not registered (status ${status})`);
  await send(op, { to: reg, data: encodeFunctionData({ abi: registryAbi, functionName: "setSubregistry", args: [tokenId, sub] }) }, `${parent} subregistry set`);
  return sub;
}

/** Resolver proxy administered by the operator; `salt` undefined = its canonical (shared) OwnedResolver. */
export async function ensureResolver(op: Wallet, salt?: string): Promise<Hex> {
  const A = op.account.address;
  const s = salt ? BigInt(salt) : saltFor("OwnedResolver", A);
  const resolver = await proxyAddress(A, s);
  if (await hasCode(resolver)) return resolver;
  const init = encodeFunctionData({ abi: initAbi, functionName: "initialize", args: [[{ account: A, roleBitmap: ALL_ROLES }], []] });
  await send(op, { to: FACTORY, data: encodeFunctionData({ abi: factoryAbi, functionName: "deployProxy", args: [RESOLVER_IMPL, s, init] }) }, `resolver deploy (salt ${salt ?? "canonical"}) ${resolver}`);
  return resolver;
}

/** Create `name` under its parent's subregistry (owner = operator), or point it at `resolver` if it exists. */
export async function ensureName(op: Wallet, name: string, resolver: Hex) {
  const A = op.account.address, label = name.split(".")[0], parent = name.slice(label.length + 1);
  const reg = await parentRegistry(name);
  const st = await stateOf(reg, label);
  if (st.status === REGISTERED) {
    if (sameAddr(await resolverOf(name), resolver)) return console.log(`${name}: exists on ${resolver}`);
    await send(op, { to: reg, data: encodeFunctionData({ abi: registryAbi, functionName: "setResolver", args: [BigInt(labelhash(label)), resolver] }) }, `${name} resolver set`);
    return;
  }
  // A subname may not outlive its parent: expire together with it.
  const parentState = await stateOf(await parentRegistry(parent), parent.split(".")[0]);
  await send(op, { to: reg, data: encodeFunctionData({ abi: registryAbi, functionName: "register", args: [label, A, zeroAddress, resolver, OWNER_ROLES, parentState.expiry] }) }, `${name} create`);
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

