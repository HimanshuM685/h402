// Quote, sign, send: shared by the CLI, the marketplace test buyer and the wallet signer.
// Split so callers can run policy checks between quote and signing, and record the tx id before sending.
import { x402Client, x402HTTPClient } from "@x402/core/client";
import { createClientHederaSigner, createHederaClient, extractTransactionFromPayload, inspectHederaTransaction, type ClientHederaSigner } from "@x402/hedera";
import { ExactHederaScheme } from "@x402/hedera/exact/client";
import { AccountId, PrivateKey, TokenId, TransactionId, TransferTransaction } from "@hiero-ledger/sdk";
import { NETWORK } from "./pins.ts";

export type Quote = Awaited<ReturnType<x402HTTPClient["getPaymentRequiredResponse"]>>;
export type Accept = Quote["accepts"][number];
export type Signed = Awaited<ReturnType<typeof signQuote>>;

// Default spend controls stay on (USDC only, capped); the wallet signer adds stricter policy on top.
// With a memo, the transfer carries it (see buildMemo); the facilitator only adds its fee-payer signature.
export const httpClientFor = (accountId: string, key: PrivateKey, memo?: string) =>
  new x402HTTPClient(new x402Client()
    .register(NETWORK, new ExactHederaScheme(memo ? memoSigner(accountId, key, memo) : createClientHederaSigner(accountId, key, { network: NETWORK }))));

/** `x402v2|h402|<path>[|ens=<name>]`, at most 100 bytes (Hedera's memo limit). Cuts the path, then the name, never the prefix. */
export function buildMemo(path: string, ens?: string) {
  const prefix = "x402v2|h402|", tail = ens ? `|ens=${ens}` : "";
  const room = 100 - prefix.length - Buffer.byteLength(tail);
  if (room >= 1) return prefix + cut(path, room) + tail;
  return cut(prefix + cut(path, 20) + tail, 100);
}
const cut = (s: string, bytes: number) => { while (Buffer.byteLength(s) > bytes) s = s.slice(0, -1); return s; };

// Same transfer as @x402/hedera's createClientHederaSigner (USDC only), plus a transaction memo set before freezing.
function memoSigner(accountId: string, key: PrivateKey, memo: string): ClientHederaSigner {
  const payer = AccountId.fromString(accountId);
  return {
    accountId: payer.toString(),
    async createPartiallySignedTransferTransaction(req) {
      if (req.network !== NETWORK) throw new Error(`unsupported network ${req.network}`);
      const feePayer = (req.extra as any)?.feePayer;
      if (typeof feePayer !== "string") throw new Error("feePayer is required in paymentRequirements.extra");
      const amount = BigInt(req.amount);
      if (amount <= 0n) throw new Error("amount must be greater than zero");
      const token = TokenId.fromString(req.asset);
      const tx = new TransferTransaction()
        .addTokenTransfer(token, payer, -amount)
        .addTokenTransfer(token, AccountId.fromString(req.payTo), amount)
        .setTransactionId(TransactionId.generate(AccountId.fromString(feePayer)))
        .setTransactionMemo(memo);
      const client = createHederaClient(NETWORK);
      try { return Buffer.from((await tx.freezeWith(client).sign(key)).toBytes()).toString("base64"); }
      finally { client.close(); }
    },
  };
}

const hasBody = (method: string) => !["GET", "HEAD", "DELETE"].includes(method);

/** Query-style methods carry the input as query params (Bazaar `queryParams`); others as a JSON body. */
const send = (url: string, method: string, body: unknown, headers: Record<string, string> = {}, timeoutMs = 60_000) => {
  const u = new URL(url);
  if (!hasBody(method)) for (const [k, v] of Object.entries((body ?? {}) as Record<string, unknown>)) {
    u.searchParams.set(k, typeof v === "string" ? v : JSON.stringify(v));
  }
  return fetch(u, {
    method,
    headers: { "content-type": "application/json", ...headers },
    body: hasBody(method) ? JSON.stringify(body ?? {}) : undefined,
    redirect: "manual", // a redirect must not drop PAYMENT-RESPONSE or replay the payment elsewhere
    signal: AbortSignal.timeout(timeoutMs),
  });
};

/** @x402/express settles for any status < 400, so that is what "delivered" means. */
export const delivered = (status: number) => status >= 200 && status < 400;

/** Ask the route for its live 402 quote. Throws if the route does not answer 402. */
export async function fetchQuote(http: x402HTTPClient, url: string, method: string, body: unknown): Promise<Quote> {
  const r = await send(url, method, body);
  if (r.status !== 402) throw new Error(`expected 402 from ${url}, got ${r.status}`);
  return http.getPaymentRequiredResponse(h => r.headers.get(h), await r.json().catch(() => undefined));
}

/** Sign exactly `accept`. Returns the payload plus the decoded Hedera transaction (id, transfers). */
export async function signQuote(http: x402HTTPClient, quote: Quote, accept: Accept) {
  const payload = await http.createPaymentPayload({ ...quote, accepts: [accept] });
  const tx = inspectHederaTransaction(extractTransactionFromPayload(payload.payload as any));
  return { payload, tx };
}

/** Replay the request with the payment header; parse result and PAYMENT-RESPONSE. */
export async function sendSigned(http: x402HTTPClient, url: string, method: string, body: unknown, signed: Signed, timeoutMs?: number) {
  const r = await send(url, method, body, http.encodePaymentSignatureHeader(signed.payload), timeoutMs);
  const text = await r.text();
  let settle: ReturnType<x402HTTPClient["getPaymentSettleResponse"]> | undefined;
  try { settle = http.getPaymentSettleResponse(h => r.headers.get(h)); } catch { /* no PAYMENT-RESPONSE header */ }
  let result: unknown = text;
  try { result = JSON.parse(text); } catch { /* keep text */ }
  return { status: r.status, result, settle };
}

export async function payQuote(http: x402HTTPClient, url: string, method: string, body: unknown, quote: Quote, accept: Accept) {
  return sendSigned(http, url, method, body, await signQuote(http, quote, accept));
}

/** Pull the Bazaar discovery info the merchant extension publishes. */
export function bazaarOf(quote: Quote) {
  const b = (quote as any).extensions?.bazaar;
  if (!b?.info?.input) return undefined;
  const props = b.schema?.properties?.input?.properties ?? {};
  return {
    method: b.info.input.method as string,
    exampleInput: b.info.input.body ?? b.info.input.queryParams ?? {},
    inputSchema: props.body ?? props.queryParams ?? {},
    outputExample: b.info.output?.example,
  };
}
