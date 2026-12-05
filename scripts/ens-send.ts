// Broadcast ens-cli calldata on Sepolia (ens-cli only prints unsigned { to, data, value }).
//   ens subname create a.parent.eth --owner 0x… --chain sepolia --json | pnpm ens:send [--key-env ENS_OPERATOR_KEY]
//   pnpm ens:send approve <token> <spender> <amount-atomic>      (ERC-20 allowance, e.g. MockUSDC for registration)
import { encodeFunctionData, parseAbi } from "viem";
import { send, walletFrom } from "../packages/shared/src/ens-tx.ts";

const args = process.argv.slice(2);
const k = args.indexOf("--key-env");
const keyEnv = k >= 0 ? args.splice(k, 2)[1] : "ENS_OPERATOR_KEY";
const w = walletFrom(keyEnv);
console.log(`from ${w.account.address} on ${w.chain.name}`);

if (args[0] === "approve") {
  const [, token, spender, amount] = args;
  if (!token || !spender || !/^\d+$/.test(amount ?? "")) throw new Error("usage: ens:send approve <token> <spender> <amount-atomic>");
  const data = encodeFunctionData({ abi: parseAbi(["function approve(address,uint256) returns (bool)"]), functionName: "approve", args: [spender as `0x${string}`, BigInt(amount)] });
  await send(w, { to: token, data }, "approve");
} else {
  let input = "";
  for await (const chunk of process.stdin) input += chunk;
  const tx = JSON.parse(input.slice(input.indexOf("{")));
  if (!tx.to || !tx.data) throw new Error("stdin must be ens-cli JSON with to and data");
  await send(w, tx, "sent");
}
