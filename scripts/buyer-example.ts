// Minimal x402 buyer for teams not using MCP. Pays a route in testnet USDC from your own Hedera account.
// Standalone: npm i @x402/core@2.33.0 @x402/hedera@2.33.0 @hiero-ledger/sdk@2.90.1
// HEDERA_ID=0.0.x HEDERA_KEY=<ecdsa hex> npx tsx buyer-example.ts [url] [json body]
// With no url it buys one $0.10 cited report from the h402 report agent. For a $0.01 search:
//   pnpm buyer:example https://supplier.h402.007575.xyz/search '{"query":"How does x402 settle on Hedera?"}'
import { x402Client, x402HTTPClient } from "@x402/core/client";
import { ExactHederaScheme } from "@x402/hedera/exact/client";
import { AccountId, Client, PrivateKey, TokenAssociateTransaction, TransactionId, TransferTransaction } from "@hiero-ledger/sdk";

const USDC = "0.0.429274";
const MIRROR = "https://testnet.mirrornode.hedera.com";
const fail = (msg: string): never => { console.error(msg); process.exit(1); };

const { HEDERA_ID, HEDERA_KEY } = process.env;
if (!HEDERA_ID || !/^0\.0\.\d+$/.test(HEDERA_ID) || !HEDERA_KEY) fail(`Set HEDERA_ID (0.0.x) and HEDERA_KEY (ECDSA private key hex) for a Hedera testnet account.
Get one free at https://portal.hedera.com. The first run associates it with testnet USDC; then fund it at https://faucet.circle.com (Hedera Testnet) and run again.
Example: HEDERA_ID=0.0.1234 HEDERA_KEY=3030... pnpm buyer:example`);
const [url = "https://report.h402.007575.xyz/report", body = JSON.stringify({ topic: "How does x402 settle on Hedera?" })] = process.argv.slice(2);
let key: PrivateKey;
try { key = PrivateKey.fromStringECDSA(HEDERA_KEY!); } catch { fail("HEDERA_KEY is not an ECDSA private key. The Hedera portal shows it as the HEX encoded private key."); }

// USDC is an HTS token: the account must be associated with it before it can hold or send it.
const tokens = await fetch(`${MIRROR}/api/v1/accounts/${HEDERA_ID}/tokens?token.id=${USDC}`).then(r => r.ok ? r.json() : fail(`Mirror node: account ${HEDERA_ID} not found on testnet (HTTP ${r.status}).`));
let balance = tokens.tokens?.[0]?.balance as number | undefined;
if (balance === undefined) {
  console.log(`Associating ${HEDERA_ID} with testnet USDC ${USDC} (one-time, costs about $0.05 in testnet HBAR)...`);
  const client = Client.forTestnet().setOperator(AccountId.fromString(HEDERA_ID!), key!);
  const tx = await new TokenAssociateTransaction().setAccountId(HEDERA_ID!).setTokenIds([USDC]).execute(client);
  await tx.getReceipt(client);
  client.close();
  balance = 0;
}

const post = (h = {}) => fetch(url, { method: "POST", headers: { "content-type": "application/json", ...h }, body });
const quoteRes = await post();
if (quoteRes.status !== 402) fail(`Expected 402 Payment Required from ${url}, got ${quoteRes.status}: ${(await quoteRes.text()).slice(0, 200)}`);
// Same transfer the @x402/hedera signer builds, plus a memo naming the route (format: x402v2|h402|<path>, max 100 bytes).
const memo = ("x402v2|h402|" + new URL(url).pathname).slice(0, 100);
const signer = {
  accountId: HEDERA_ID!,
  async createPartiallySignedTransferTransaction(req: { asset: string; amount: string; payTo: string; extra?: Record<string, unknown> }) {
    const amount = BigInt(req.amount);
    const tx = new TransferTransaction()
      .addTokenTransfer(req.asset, HEDERA_ID!, -amount).addTokenTransfer(req.asset, req.payTo, amount)
      .setTransactionId(TransactionId.generate(String(req.extra?.feePayer))).setTransactionMemo(memo);
    const client = Client.forTestnet();
    try { return Buffer.from((await tx.freezeWith(client).sign(key!)).toBytes()).toString("base64"); } finally { client.close(); }
  },
};
const http = new x402HTTPClient(new x402Client().register("hedera:testnet", new ExactHederaScheme(signer as any)));
const quote = http.getPaymentRequiredResponse(h => quoteRes.headers.get(h), await quoteRes.json());
const { amount, payTo } = quote.accepts[0];
console.log(`price: ${Number(amount) / 1e6} USDC to ${payTo}; your balance: ${balance / 1e6} USDC`);
if (balance < Number(amount)) fail(`Not enough testnet USDC. Fund ${HEDERA_ID} at https://faucet.circle.com (choose Hedera Testnet), wait a few seconds, and run again.`);

const paid = await post(http.encodePaymentSignatureHeader(await http.createPaymentPayload(quote)));
const text = await paid.text();
if (!paid.ok) fail(`Payment failed (${paid.status}): ${text.slice(0, 300)}`);
let books: unknown;
try { books = JSON.parse(text).books; } catch { /* not JSON */ }
console.log(text.slice(0, 1000));
if (books) console.log(`\nBooks for this job: ${JSON.stringify(books)}`);
const tx = http.getPaymentSettleResponse(h => paid.headers.get(h)).transaction;
console.log(`\nSettled on Hedera: https://hashscan.io/testnet/transaction/${tx}`);
