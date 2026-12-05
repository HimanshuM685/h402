// Spike: set one ENSIP-24 data record on <name> and read it back through the Universal Resolver.
//   pnpm ens:spike <name>        (operator must manage the name's resolver)
import { encodeFunctionData, toHex } from "viem";
import { dnsEncode, getData } from "../packages/shared/src/ens.ts";
import { resolverAbi, resolverOf, send, walletFrom } from "../packages/shared/src/ens-tx.ts";

const name = process.argv[2];
if (!name) throw new Error("usage: pnpm ens:spike <name>");
const resolver = await resolverOf(name);
if (!resolver) throw new Error(`${name} has no resolver`);
const value = toHex(`spike ${Date.now()}`);
await send(walletFrom("ENS_OPERATOR_KEY"), { to: resolver, data: encodeFunctionData({ abi: resolverAbi, functionName: "setData", args: [dnsEncode(name), "com.h402.spike", value] }) }, "setData");
const back = await getData(name, "com.h402.spike");
console.log(back === value ? `OK: read back ${back} through the Universal Resolver` : `MISMATCH: wrote ${value}, read ${back}`);
