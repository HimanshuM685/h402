// ENS (ENSv2, Sepolia by default) agent identity: read an agent's records live and check them against Hedera.
// The chain is the source of truth; nothing here trusts the market database for identity.
import { BaseError, ContractFunctionRevertedError, type Hex, createPublicClient, decodeFunctionResult, encodeFunctionData, http, isAddress, namehash, parseAbi, toHex } from "viem";
import { mainnet, sepolia } from "viem/chains";
import { normalize } from "viem/ens";
import { USDC } from "./pins.ts";
import { payToFromEvm } from "./mirror.ts";
import { type Entry, hederaLongZero, parseEntries, registryKey } from "./erc7930.ts";
import { type Consent, accountsKey, decodeAccounts, proofKey, verifyConsent } from "./ensip28.ts";

export const HEDERA_EVM_CHAIN = 296;                       // Hedera testnet's EVM chain id: eip155:296
export const HEDERA_COIN_TYPE = 0x80000000 + HEDERA_EVM_CHAIN; // ENSIP-11 coin type for that chain (2147483944)
export const STATUS_KEY = "com.h402.status";
export const PRICE_KEY = "com.h402.price-usd";
export const DEFAULT_ERC8004_REGISTRY = "0x8004A818BFB912233c491871b3d84c89A494BD9e"; // ERC-8004 IdentityRegistry, Sepolia

export const ensChain = () => process.env.ENS_CHAIN === "mainnet" ? mainnet : sepolia;
export const erc8004Registry = () => (process.env.ERC8004_REGISTRY || DEFAULT_ERC8004_REGISTRY) as Hex;
const TIMEOUT = 8_000;

let client: ReturnType<typeof createPublicClient> | undefined;
export const ensClient = () => (client ??= createPublicClient({
  chain: ensChain(), transport: http(process.env.SEPOLIA_RPC_URL || undefined, { timeout: TIMEOUT }),
}) as any);
let hedera: ReturnType<typeof createPublicClient> | undefined;
const hederaRpc = () => (hedera ??= createPublicClient({
  transport: http(process.env.HEDERA_JSON_RPC_URL || "https://testnet.hashio.io/api", { timeout: TIMEOUT }),
}) as any);

/** DNS wire format, as the Universal Resolver and ENSv2 resolvers expect. */
export const dnsEncode = (name: string): Hex =>
  toHex(Buffer.concat([...name.split(".").map(l => { const b = Buffer.from(l); return Buffer.concat([Buffer.from([b.length]), b]); }), Buffer.from([0])]));

const urAbi = parseAbi(["function resolve(bytes name, bytes data) view returns (bytes, address)"]);
const dataAbi = parseAbi(["function data(bytes32 node, string key) view returns (bytes)"]);
const registryAbi = parseAbi(["function tokenURI(uint256 agentId) view returns (string)"]);
const universalResolver = () => (process.env.ENS_UNIVERSAL_RESOLVER || ensChain().contracts.ensUniversalResolver.address) as Hex;

/** ENSIP-24 data record through the Universal Resolver. Null when unset or the name has no resolver (a revert).
 *  RPC and timeout errors throw, so callers record a warning instead of reading "no consent". */
export async function getData(name: string, key: string): Promise<Hex | null> {
  const call = encodeFunctionData({ abi: dataAbi, args: [namehash(name), key] });
  try {
    const [res] = await ensClient().readContract({ address: universalResolver(), abi: urAbi, functionName: "resolve", args: [dnsEncode(name), call] }) as [Hex, Hex];
    const v = decodeFunctionResult({ abi: dataAbi, data: res }) as Hex;
    return v === "0x" ? null : v;
  } catch (e) {
    if (e instanceof BaseError && e.walk(c => c instanceof ContractFunctionRevertedError)) return null;
    throw e;
  }
}

/** Live readers, swappable in tests. */
export type Readers = {
  text(name: string, key: string): Promise<string | null>;
  addr(name: string, coinType: number): Promise<string | null>;
  data(name: string, key: string): Promise<Hex | null>;
  payTo(alias: string): Promise<{ accountId: string; warnings: string[] } | undefined>;
  hasCode(account: string): Promise<boolean>;
  /** ENS names listed in the ERC-8004 registration file of agentId. */
  registryNames(agentId: string): Promise<string[]>;
};

export const liveReaders: Readers = {
  text: (name, key) => ensClient().getEnsText({ name, key }),
  addr: (name, coinType) => ensClient().getEnsAddress({ name, coinType: BigInt(coinType) }),
  data: getData,
  payTo: payToFromEvm,
  hasCode: async account => ((await hederaRpc().getCode({ address: account as Hex })) ?? "0x") !== "0x",
  async registryNames(agentId) {
    const uri = await ensClient().readContract({ address: erc8004Registry(), abi: registryAbi, functionName: "tokenURI", args: [BigInt(agentId)] }) as string;
    const file = await readRegistrationFile(uri);
    return (file?.services ?? []).filter((s: any) => String(s?.name).toUpperCase() === "ENS").map((s: any) => String(s.endpoint).toLowerCase());
  },
};

async function readRegistrationFile(uri: string): Promise<any> {
  if (uri.startsWith("data:application/json;base64,")) return JSON.parse(Buffer.from(uri.split(",")[1], "base64").toString());
  if (!uri.startsWith("https://")) return undefined;
  const r = await fetch(uri, { redirect: "error", signal: AbortSignal.timeout(TIMEOUT) });
  const text = await r.text();
  return r.ok && text.length < 65_536 ? JSON.parse(text) : undefined;
}

export type AgentView = {
  name: string; node: Hex; alias: string | null; accountId: string | null;
  records: { context: string | null; endpoints: { mcp: string | null; web: string | null; a2a: string | null }; status: string | null; priceUsd: string | null };
  paymentPreference: { raw: Hex | null; entries: Entry[] | null; usdcHederaTestnet: boolean };
  accounts: { address: string; chainId: number; consent: Consent; expiresAt?: number }[];
  registry: { registry: string; agentId: string; textRecord: boolean; uriNamesThisName: boolean } | null;
  checks: { forward: boolean; mirror: boolean; consent: boolean; registry: boolean; payment: boolean };
  /** True when a lookup failed (RPC down, rate limit), so an unverified result is not final. */
  verified: boolean; incomplete: boolean; warnings: string[]; chainId: number;
};

/** Read one agent name. `agentId` is a hint (from the market's cache); both directions of the link are checked on chain. */
export async function resolveAgent(rawName: string, opts: { agentId?: string | null } = {}, r: Readers = liveReaders): Promise<AgentView> {
  const name = normalize(rawName);
  const chainId = ensChain().id;
  const warnings: string[] = [];
  let incomplete = false;
  const soft = <T>(p: Promise<T>, what: string, fallback: T) => p.catch(e => { incomplete = true; warnings.push(`${what}: ${(e as Error).message.split("\n")[0]}`); return fallback; });

  const [hederaAddr, ethAddr, context, mcp, web, a2a, status, priceUsd, pref, listed] = await Promise.all([
    soft(r.addr(name, HEDERA_COIN_TYPE), "address (Hedera)", null), soft(r.addr(name, 60), "address (ETH)", null),
    soft(r.text(name, "agent-context"), "agent-context", null),
    soft(r.text(name, "agent-endpoint[mcp]"), "endpoint mcp", null), soft(r.text(name, "agent-endpoint[web]"), "endpoint web", null),
    soft(r.text(name, "agent-endpoint[a2a]"), "endpoint a2a", null),
    soft(r.text(name, STATUS_KEY), "status", null), soft(r.text(name, PRICE_KEY), "price", null),
    soft(r.data(name, "payment-preference"), "payment-preference", null), soft(r.data(name, accountsKey(HEDERA_EVM_CHAIN)), "accounts", null),
  ]);
  const alias = [hederaAddr, ethAddr].find(a => a && isAddress(a) && !/^0x0{40}$/i.test(a))?.toLowerCase() ?? null;

  let accountId: string | null = null;
  if (alias) {
    const hit = await soft(r.payTo(alias), "mirror", undefined);
    if (hit) { accountId = hit.accountId; warnings.push(...hit.warnings); }
    else if (!warnings.some(w => w.startsWith("mirror"))) warnings.push("no Hedera account has this EVM alias");
  }

  const addresses = listed ? decodeAccounts(listed) : [];
  if (alias && !addresses.some(a => a.toLowerCase() === alias)) addresses.push(alias as Hex); // the paid account is always checked
  const accounts = await Promise.all(addresses.map(async address => {
    const proof = await soft(r.data(name, proofKey(HEDERA_EVM_CHAIN, address)), "consent proof", null);
    const v = await soft(verifyConsent({ name, accountChainId: HEDERA_EVM_CHAIN, account: address, proof, recordsChainId: chainId, hasCode: r.hasCode }),
      "consent check", { consent: "missing" as Consent });
    return { address: address.toLowerCase(), chainId: HEDERA_EVM_CHAIN, ...v };
  }));

  const entries = pref ? parseEntries(pref) : null;
  if (pref && !entries) warnings.push("payment-preference is malformed and is ignored");
  const usdc = hederaLongZero(USDC).toLowerCase();
  const usdcHederaTestnet = !!entries?.some(e => e.chainId === HEDERA_EVM_CHAIN && e.address === usdc);

  let registry: AgentView["registry"] = null;
  if (opts.agentId) {
    const key = registryKey(chainId, erc8004Registry(), opts.agentId);
    const [text, names] = await Promise.all([soft(r.text(name, key), "registry record", null), soft(r.registryNames(opts.agentId), "registry file", [] as string[])]);
    registry = { registry: `eip155:${chainId}:${erc8004Registry()}`, agentId: opts.agentId, textRecord: !!text, uriNamesThisName: names.includes(name) };
  }

  const consentOk = !!alias && accounts.some(a => a.address === alias && a.consent === "valid");
  const checks = {
    forward: !!alias, mirror: !!accountId, consent: consentOk,
    registry: !!registry?.textRecord && !!registry.uriNamesThisName, payment: usdcHederaTestnet,
  };
  return {
    name, node: namehash(name), alias, accountId,
    records: { context, endpoints: { mcp, web, a2a }, status, priceUsd },
    paymentPreference: { raw: pref, entries, usdcHederaTestnet }, accounts, registry, checks,
    verified: checks.forward && checks.mirror && checks.consent, incomplete, warnings, chainId,
  };
}

// Bounded cache: hits 60 s (status switches show up within a minute), failures 30 s. `fresh` bypasses it (buyers).
const cache = new Map<string, { at: number; ttl: number; v: Promise<AgentView> }>();
export function resolveAgentCached(name: string, opts: { agentId?: string | null; fresh?: boolean } = {}, r: Readers = liveReaders) {
  const key = `${name.toLowerCase()}#${opts.agentId ?? ""}`;
  const hit = cache.get(key);
  if (!opts.fresh && hit && Date.now() - hit.at < hit.ttl) return hit.v;
  if (cache.size > 500) cache.clear();
  const v = resolveAgent(name, opts, r);
  const entry = { at: Date.now(), ttl: 30_000, v };
  cache.set(key, entry);
  v.then(a => { if (a.checks.forward && !a.warnings.length) entry.ttl = 60_000; }, () => cache.delete(key));
  return v;
}

/** Looks like a dotted ENS name (not a Hedera id or URL). */
export const looksLikeEnsName = (s: string) => /^[^\s/:@]+\.[a-z0-9-]{2,}$/i.test(s) && !/^\d+\.\d+\.\d+$/.test(s);
