// Publish h402's agents under ENS_PARENT_NAME on Sepolia. Idempotent: reads state first and skips what is done.
//   pnpm ens:setup              subregistry, report + supplier names on dedicated resolvers, records, EAC grants, ENSIP-28 proofs
//   pnpm ens:setup --registry   ERC-8004 registration for each name + the ENSIP-25 agent-registration record (after deploy)
// Needs: ENS_PARENT_NAME, ENS_OPERATOR_KEY (owns the parent), SEPOLIA_RPC_URL, REPORT_ID/KEY, SUPPLIER_ID/KEY, DATABASE_URL.
// Structural steps use ens-cli calldata (ENS_CLI, default `ens`); record writes and grants are direct resolver calls.
import { type Hex, decodeEventLog, encodeFunctionData, parseAbi } from "viem";
import { sql } from "../packages/shared/src/db.ts";
import { PUBLIC_URL } from "../packages/shared/src/pins.ts";
import { HEDERA_EVM_CHAIN, PRICE_KEY, STATUS_KEY, ensChain, ensClient, erc8004Registry, liveReaders } from "../packages/shared/src/ens.ts";
import { registryKey } from "../packages/shared/src/erc7930.ts";
import { accountsKey, encodeAccounts, proofKey, signConsent } from "../packages/shared/src/ensip28.ts";
import { agentRecords, aliasOf, parentName } from "../apps/market/src/ens-agents.ts";
import { type RecordWrite, canSetText, ensCli, ensureName, ensureResolver, rawKey, resolverAbi, sameAddr, send, textSetter, walletFrom, writeRecords } from "./ens-tx.ts";

const parent = parentName();
const op = walletFrom("ENS_OPERATOR_KEY");
const A = op.account.address;
const chainId = ensChain().id;
const CONSENT_DAYS = 90;

// Each agent gets its own resolver: EAC roles are per resolver instance, so a delegated key stays scoped to one name.
const agents = [
  { label: "report", idEnv: "REPORT_ID", keyEnv: "REPORT_KEY", salt: "1", delegated: [STATUS_KEY, PRICE_KEY], price: true },
  { label: "supplier", idEnv: "SUPPLIER_ID", keyEnv: "SUPPLIER_KEY", salt: "2", delegated: [STATUS_KEY], price: false },
];

async function ensureSubregistry() {
  const out = ensCli("subregistry", "deploy", parent, "--deployer", A);
  if (out.alreadySet) return console.log(`subregistry for ${parent}: already set`);
  const registry = out.registry ?? out.subregistry ?? out.address;
  if (!registry) throw new Error(`ens-cli did not return the subregistry address: ${JSON.stringify(out)}`);
  if (!out.alreadyDeployed) await send(op, out, "subregistry deploy");
  await send(op, ensCli("subregistry", "set", parent, "--registry", registry), "subregistry set");
}

async function setup() {
  await ensureSubregistry();
  for (const a of agents) {
    const accountId = process.env[a.idEnv];
    if (!accountId) { console.warn(`${a.idEnv} unset: skipping ${a.label}`); continue; }
    const alias = await aliasOf(accountId);
    if (!alias) { console.warn(`${accountId} has no EVM alias on the mirror: skipping ${a.label}`); continue; }
    const name = `${a.label}.${parent}`;
    const resolver = await ensureResolver(op, a.salt);
    await ensureName(op, name, resolver);

    // ENSIP-28: the account's own key signs consent to be listed by this name (records live on `chainId`).
    const key = walletFrom(a.keyEnv);
    if (!sameAddr(key.account.address, alias)) throw new Error(`${a.keyEnv} does not control alias ${alias}`);
    const { proof } = await signConsent(rawKey(a.keyEnv), name, HEDERA_EVM_CHAIN, BigInt(Math.floor(Date.now() / 1000) + CONSENT_DAYS * 86400), chainId);
    const proofNow = await liveReaders.data(name, proofKey(HEDERA_EVM_CHAIN, alias));
    const writes: RecordWrite[] = [
      ...(await agentRecords(accountId, alias, { price: a.price })),
      { type: "data", key: accountsKey(HEDERA_EVM_CHAIN), value: encodeAccounts([alias]) },
      { type: "data", key: "accounts-chains", value: `0x${BigInt(HEDERA_EVM_CHAIN).toString(16).padStart(64, "0")}` },
    ];
    if (!proofNow) writes.push({ type: "data", key: proofKey(HEDERA_EVM_CHAIN, alias), value: proof }); // keep a still-valid proof
    // Status and price belong to the agent after the first write: never overwrite them on re-runs.
    const owned = (await Promise.all([STATUS_KEY, PRICE_KEY].map(k => liveReaders.text(name, k).catch(() => null))));
    await writeRecords(op, name, resolver, writes.filter(w => !(w.type === "text" && [STATUS_KEY, PRICE_KEY].includes(w.key) && owned[w.key === STATUS_KEY ? 0 : 1])));

    // Enhanced Access Control: the agent's alias may edit exactly these text keys on its own resolver.
    for (const k of a.delegated) {
      if (await canSetText(resolver, alias as Hex, name, k)) { console.log(`${name}: ${alias} may already set ${k}`); continue; }
      await send(op, { to: resolver, data: encodeFunctionData({ abi: resolverAbi, functionName: "grantSetterRoles", args: [textSetter(k), alias as Hex] }) }, `${name} grant ${k}`);
    }
    const allowed = await Promise.all(a.delegated.map(k => canSetText(resolver, alias as Hex, name, k)));
    const forbidden = await canSetText(resolver, alias as Hex, name, "agent-context");
    console.log(`${name}: EAC check: ${a.delegated.map((k, i) => `${k}=${allowed[i] ? "allowed" : "DENIED"}`).join(", ")}, agent-context=${forbidden ? "ALLOWED (wrong)" : "reverts"}`);
    if (!allowed.every(Boolean) || forbidden) throw new Error(`${name}: delegation is not what it should be`);

    await sql`INSERT INTO ens_names (pay_to, label, name, resolver) VALUES (${accountId}, ${a.label}, ${name}, ${resolver})
      ON CONFLICT (pay_to) DO UPDATE SET label = EXCLUDED.label, name = EXCLUDED.name, resolver = EXCLUDED.resolver`;
  }
}

const registryAbi = parseAbi([
  "function register(string agentURI) returns (uint256 agentId)",
  "event Registered(uint256 indexed agentId, string agentURI, address indexed owner)",
]);

/** ERC-8004 entry whose registration file names the ENS name, then the ENSIP-25 record pointing back at it. */
async function registry() {
  for (const row of await sql`SELECT * FROM ens_names WHERE name LIKE ${"%." + parent} ORDER BY created_at`) {
    let agentId = row.agent_id as string | null;
    if (!agentId) {
      const agentURI = `${PUBLIC_URL}/agents/${row.label}.json`;
      await ensClient().simulateContract({ address: erc8004Registry(), abi: registryAbi, functionName: "register", args: [agentURI], account: op.account });
      const r = await send(op, { to: erc8004Registry(), data: encodeFunctionData({ abi: registryAbi, functionName: "register", args: [agentURI] }) }, `${row.name} ERC-8004 register`);
      const log = r.logs.map((l: any) => { try { return decodeEventLog({ abi: registryAbi, data: l.data, topics: l.topics }); } catch { return undefined; } }).find((e: any) => e?.eventName === "Registered");
      if (!log) throw new Error("no Registered event in the receipt");
      agentId = String((log.args as any).agentId);
      await sql`UPDATE ens_names SET agent_id = ${agentId} WHERE pay_to = ${row.pay_to}`;
      console.log(`${row.name}: ERC-8004 agent #${agentId} (${agentURI})`);
    }
    await writeRecords(op, row.name, row.resolver, [{ type: "text", key: registryKey(chainId, erc8004Registry(), agentId), value: "1" }]);
  }
}

console.log(`operator ${A} on ${ensChain().name}, parent ${parent}`);
await (process.argv.includes("--registry") ? registry() : setup());
await sql.end();
