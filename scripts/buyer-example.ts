// Minimal x402 buyer for teams not using MCP. Pays a route in testnet USDC from your own Hedera account.
// npm i @x402/core@2.33.0 @x402/hedera@2.33.0 @hiero-ledger/sdk@2.90.1
// HEDERA_ID=0.0.x HEDERA_KEY=<ecdsa hex> npx tsx buyer-example.ts https://<report-host>/report '{"topic":"How does x402 settle on Hedera?"}'
import { x402Client, x402HTTPClient } from "@x402/core/client";
import { createClientHederaSigner } from "@x402/hedera";
import { ExactHederaScheme } from "@x402/hedera/exact/client";
import { PrivateKey } from "@hiero-ledger/sdk";

const [url, body = "{}"] = process.argv.slice(2);
const signer = createClientHederaSigner(process.env.HEDERA_ID!, PrivateKey.fromStringECDSA(process.env.HEDERA_KEY!), { network: "hedera:testnet" });
const http = new x402HTTPClient(new x402Client().register("hedera:testnet", new ExactHederaScheme(signer)));
const post = (h = {}) => fetch(url, { method: "POST", headers: { "content-type": "application/json", ...h }, body });

const quoteRes = await post();
const quote = http.getPaymentRequiredResponse(h => quoteRes.headers.get(h), await quoteRes.json());
console.log("price:", quote.accepts[0].amount, "atomic USDC to", quote.accepts[0].payTo);
const paid = await post(http.encodePaymentSignatureHeader(await http.createPaymentPayload(quote)));
console.log(paid.status, await paid.text());
const tx = http.getPaymentSettleResponse(h => paid.headers.get(h)).transaction;
console.log("https://hashscan.io/testnet/transaction/" + tx);
