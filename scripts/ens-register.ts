// Register ENS_PARENT_NAME on Sepolia (ENSv2) with ENS_OPERATOR_KEY. Testnet only: gas is Sepolia ETH, the fee is
// MockUSDC, which this script mints for free. Safe to re-run: it resumes a pending commitment and stops if the name is taken.
//   pnpm ens:register [years]        (default 1 year)
// Needs in .env: ENS_PARENT_NAME (e.g. myagents.eth), ENS_OPERATOR_KEY (a fresh Sepolia wallet), optional SEPOLIA_RPC_URL.
import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { type Hex, encodeFunctionData, formatEther, parseAbi, toHex, zeroAddress, zeroHash } from "viem";
import { randomBytes } from "node:crypto";
import { ensChain, ensClient } from "../packages/shared/src/ens.ts";
import { send, walletFrom } from "./ens-tx.ts";

// Sepolia ENSv2 deployment (docs.ens.domains/ens-deployments); override if ENS redeploys.
const REGISTRAR = (process.env.ENS_ETH_REGISTRAR || "0xf633e7fc17e2bbe0d0965d18ec1821dcb754a3d3") as Hex;
const TOKEN = (process.env.ENS_PAYMENT_TOKEN || "0x240b0316df57887dbbe58b586508b19e633a14aa") as Hex; // MockUSDC, 6 decimals

const registrarAbi = parseAbi([
  "function isAvailable(string label) view returns (bool)",
  "function getRegisterPrice(string label, uint64 duration, address paymentToken) view returns (uint256 base, uint256 premium)",
  "function makeCommitment(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, bytes32 referrer) pure returns (bytes32)",
  "function commitmentAt(bytes32 commitment) view returns (uint64)",
  "function MIN_COMMITMENT_AGE() view returns (uint64)",
  "function MAX_COMMITMENT_AGE() view returns (uint64)",
  "function commit(bytes32 commitment)",
  "function register(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, address paymentToken, bytes32 referrer) returns (uint256)",
]);
const tokenAbi = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function mint(address to, uint256 amount)",
]);

if (ensChain().id !== 11155111) throw new Error("ens:register only runs on Sepolia (ENS_CHAIN=sepolia)");
const name = process.env.ENS_PARENT_NAME?.trim().toLowerCase() ?? "";
const label = name.replace(/\.eth$/, "");
if (!name.endsWith(".eth") || !/^[a-z0-9-]{3,}$/.test(label)) throw new Error("set ENS_PARENT_NAME to a name like myagents.eth (one label, 3+ characters, then .eth)");
const years = Number(process.argv[2] ?? 1);
if (!(years >= 1 && years <= 5)) throw new Error("years must be 1 to 5");
const duration = BigInt(Math.round(years * 365 * 86400));

const c = ensClient();
const w = walletFrom("ENS_OPERATOR_KEY");
const me = w.account.address;
const read = (functionName: any, args: any[] = []) => c.readContract({ address: REGISTRAR, abi: registrarAbi, functionName, args }) as Promise<any>;
const token = (functionName: any, args: any[]) => c.readContract({ address: TOKEN, abi: tokenAbi, functionName, args }) as Promise<bigint>;
const call = (to: Hex, abi: any, functionName: string, args: any[], what: string) => send(w, { to, data: encodeFunctionData({ abi, functionName, args }) }, what);

console.log(`Registering ${name} on Sepolia for ${years} year(s), owner ${me}`);
const eth = await c.getBalance({ address: me });
console.log(`Sepolia ETH: ${formatEther(eth)}`);
if (eth < 3_000_000_000_000_000n) {
  console.error("Need about 0.003 Sepolia ETH or more for gas (free from a faucet, e.g. Google Cloud's Web3 faucet or the pk910 PoW faucet).");
  process.exit(1);
}

// A pending commitment from an earlier run (secret kept locally so a crash or Ctrl-C does not waste it).
const stateFile = `.ens-register-${label}.json`;
let secret: Hex | undefined = existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, "utf8")).secret : undefined;

if (!(await read("isAvailable", [label]))) {
  console.log(`${name} is not available. If you registered it already, you are done; otherwise pick another ENS_PARENT_NAME.`);
  process.exit(0);
}

const [base, premium] = await read("getRegisterPrice", [label, duration, TOKEN]);
const price = base + premium;
console.log(`Price: ${Number(price) / 1e6} MockUSDC (test token, free to mint)`);

const have = await token("balanceOf", [me]);
if (have < price) await call(TOKEN, tokenAbi, "mint", [me, price - have + 1_000_000n], `mint ${Number(price - have + 1_000_000n) / 1e6} MockUSDC`);
if ((await token("allowance", [me, REGISTRAR])) < price) await call(TOKEN, tokenAbi, "approve", [REGISTRAR, price], "approve registrar");

// Commit, wait, register. The parent needs no resolver: agent names under it get their own (pnpm ens:setup).
const args = (s: Hex) => [label, me, s, zeroAddress, zeroAddress, duration, zeroHash];
const minAge = Number(await read("MIN_COMMITMENT_AGE")), maxAge = Number(await read("MAX_COMMITMENT_AGE"));
let committedAt = secret ? Number(await read("commitmentAt", [await read("makeCommitment", args(secret))])) : 0;
const now = () => Math.floor(Date.now() / 1000);
if (!secret || !committedAt || now() > committedAt + maxAge) {
  secret = toHex(randomBytes(32));
  writeFileSync(stateFile, JSON.stringify({ name, secret }), { mode: 0o600 });
  await call(REGISTRAR, registrarAbi, "commit", [await read("makeCommitment", args(secret))], "commit");
  committedAt = Number((await c.getBlock()).timestamp);
}
const waitS = committedAt + minAge + 15 - now();
if (waitS > 0) {
  console.log(`Waiting ${waitS} s (ENS front-running protection)...`);
  await new Promise(r => setTimeout(r, waitS * 1000));
}
await call(REGISTRAR, registrarAbi, "register", [...args(secret).slice(0, 6), TOKEN, zeroHash], "register");
unlinkSync(stateFile);

console.log(`\nDone: ${name} is yours on Sepolia until about ${new Date((now() + Number(duration)) * 1000).toISOString().slice(0, 10)}.`);
console.log(`See it: https://sepolia.app.ens.domains/${name}`);
console.log("Next: pnpm ens:setup (needs ens-cli, see DEPLOY.md), then pnpm ens:setup --registry after deploy.");
