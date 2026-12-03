// Creates ECDSA testnet accounts (buyer, supplier, report, feepayer) from the portal operator
// and associates USDC on each. Prints .env lines. Fund USDC via https://faucet.circle.com (Hedera Testnet).
import { AccountCreateTransaction, Client, Hbar, PrivateKey, TokenAssociateTransaction } from "@hiero-ledger/sdk";
import { USDC } from "../packages/shared/src/pins.ts";

const client = Client.forTestnet().setOperator(process.env.OPERATOR_ID!, PrivateKey.fromStringECDSA(process.env.OPERATOR_KEY!));
const names = process.argv.slice(2).length ? process.argv.slice(2) : ["BUYER", "SUPPLIER", "REPORT", "FEEPAYER", "TESTBUYER"];

for (const name of names) {
  const key = PrivateKey.generateECDSA();
  const rc = await (await new AccountCreateTransaction()
    .setECDSAKeyWithAlias(key)
    .setInitialBalance(new Hbar(name === "FEEPAYER" ? 20 : 5))
    .setMaxAutomaticTokenAssociations(10)
    .setAccountMemo(`h402:${name.toLowerCase()}`)
    .execute(client)).getReceipt(client);
  const id = rc.accountId!.toString();
  const assoc = await new TokenAssociateTransaction().setAccountId(id).setTokenIds([USDC]).freezeWith(client).sign(key);
  await (await assoc.execute(client)).getReceipt(client);
  console.log(`${name}_ID=${id}\n${name}_KEY=${key.toStringRaw()}`);
}
client.close();
