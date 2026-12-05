// Step 1: pay one x402 route from the CLI and print the HashScan link.
import { PrivateKey } from "@hiero-ledger/sdk";
import { buildMemo, fetchQuote, httpClientFor, payQuote } from "../packages/shared/src/x402buy.ts";
import { hashscanTx } from "../packages/shared/src/pins.ts";

const url = process.argv[2] ?? `http://localhost:${process.env.SUPPLIER_PORT ?? 4021}/search`;
const body = { query: "what is HCS", k: 3 };
const http = httpClientFor(process.env.TESTBUYER_ID!, PrivateKey.fromStringECDSA(process.env.TESTBUYER_KEY!), buildMemo(new URL(url).pathname));

const quote = await fetchQuote(http, url, "POST", body);
console.log("quote:", JSON.stringify(quote.accepts[0]));
const r = await payQuote(http, url, "POST", body, quote, quote.accepts[0]);
console.log("status:", r.status, JSON.stringify(r.result));
console.log("settle:", JSON.stringify(r.settle));
if (r.settle?.transaction) console.log("hashscan:", hashscanTx(r.settle.transaction));
