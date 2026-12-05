// Make your h402 ENS name Verified: sign ENSIP-28 consent with your payee account's key. The key never leaves this machine.
//   MERCHANT_TOKEN=<from POST /merchants> HEDERA_KEY=<payee ECDSA key> pnpm ens:consent [--renew]
// Consent lasts 90 days. Run it again to renew: it re-signs when fewer than 30 days are left, or always with --renew.
// Same as `pnpm merchant ens consent <token>`.
import { publishConsent } from "../packages/shared/src/ens-consent-client.ts";

const token = process.env.MERCHANT_TOKEN;
if (!token || !process.env.HEDERA_KEY) throw new Error("usage: MERCHANT_TOKEN=… HEDERA_KEY=<payee ECDSA key> pnpm ens:consent");
console.log(await publishConsent(process.env.H402_API ?? "https://api.h402.007575.xyz", token, "HEDERA_KEY", process.argv.includes("--renew")));
