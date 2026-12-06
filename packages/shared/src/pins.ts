// Pinned protocol values. Mirror in README and tests.
export const X402_VERSION = 2;
export const SCHEME = "exact";
export const NETWORK = "hedera:testnet";
export const USDC = "0.0.429274"; // HTS testnet USDC, 6 decimals
export const USDC_DECIMALS = 6;
export const TRANSFER_METHOD = "cryptoTransfer";
export const SUPPLIER_PRICE_USD = 0.01; // Built-in demo routes meet the hosted facilitator's minimum.
export const QUOTE_PRICE_USD = 0.01; // Uniswap quote agent: the facilitator minimum is 0.01 USDC.
export const DEPTH_PRICE_USD = 0.02; // quote agent POST /depth (up to 5 Uniswap quotes)
export const SWAP_PLAN_PRICE_USD = 0.02; // quote agent POST /swap-plan (approval check, quote and swap calldata)
export const MIRROR = "https://testnet.mirrornode.hedera.com";
export const FACILITATOR_URL = process.env.FACILITATOR_URL || "https://hedera.007575.xyz";
const DOMAIN = process.env.DOMAIN || "";
export const PUBLIC_URL = process.env.PUBLIC_URL || (DOMAIN ? `https://api.${DOMAIN}` : "http://localhost:4000"); // market API
export const SITE_URL = DOMAIN ? `https://${DOMAIN}` : "https://h402.007575.xyz"; // public frontend
export const hashscanTx = (txId: string) => `https://hashscan.io/testnet/transaction/${txId}`;
