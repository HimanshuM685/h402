// Pinned protocol values. Mirror in README and tests.
export const X402_VERSION = 2;
export const SCHEME = "exact";
export const NETWORK = "hedera:testnet";
export const USDC = "0.0.429274"; // HTS testnet USDC, 6 decimals
export const USDC_DECIMALS = 6;
export const TRANSFER_METHOD = "cryptoTransfer";
export const MIRROR = "https://testnet.mirrornode.hedera.com";
export const FACILITATOR_URL = process.env.FACILITATOR_URL ?? "https://facilitator.amnt.io/testnet";
export const hashscanTx = (txId: string) => `https://hashscan.io/testnet/transaction/${txId}`;
