import Link from "next/link";
import {
  agentHref, aliasEtherscanUrl, ensAppUrl, hashscanAccountUrl, shortId,
} from "../lib/ens";

export type EnsIdentityProps = {
  /** Verified ENS name from live /ens resolution (or listing ensName already joined by the market). */
  name?: string | null;
  /** Hedera account 0.0.x (always preferred as the payout identity). */
  account?: string | null;
  /** EVM alias on Sepolia / Hedera (eip155:296), when known from /ens. */
  alias?: string | null;
  network?: "testnet" | "mainnet";
  /** Compact list/table cell vs a slightly richer inline block. */
  compact?: boolean;
  /** Live check result when known: true shows ✓, false renders the name muted as unverified. */
  verified?: boolean | null;
  /** Show the expandable resolution chain (ENS → 0x → 0.0.x). */
  chain?: boolean;
  className?: string;
};

/**
 * Prefer a verified ENS name; fall back to the short Hedera account / address with no layout jump.
 * Primary click on the name goes to /agents/<name> (Hedera-side chain view). Sepolia links live in the chain expand.
 */
export function EnsIdentity({
  name, account, alias, verified, network = "testnet", compact = true, chain = true, className,
}: EnsIdentityProps) {
  const ens = name?.trim().toLowerCase() || null;
  const hedera = account?.trim() || null;
  const evm = alias?.trim().toLowerCase() || null;
  const fallback = hedera || evm || "";
  const showChain = chain && ens && (hedera || evm);

  return (
    <span className={["ens-identity", compact ? "ens-compact" : "ens-block", className].filter(Boolean).join(" ")}>
      {ens ? (
        <Link className={verified === false ? "ens-name ens-unverified" : "ens-name"} href={agentHref(ens)}
          title={`${ens}${hedera ? ` → ${hedera}` : ""}${verified === false ? " (unverified: not payable by name)" : verified ? " (verified: payable by name)" : ""}`}>
          {ens}{verified && <span className="ens-verified" aria-label="verified">✓</span>}
        </Link>
      ) : hedera ? (
        <a className="ens-fallback" href={hashscanAccountUrl(hedera, network)} target="_blank" rel="noreferrer" title={hedera}>
          <code>{shortId(hedera)}</code>
        </a>
      ) : (
        <code className="ens-fallback" title={fallback || undefined}>{fallback ? shortId(fallback) : "—"}</code>
      )}
      {showChain && (
        <details className="ens-chain">
          <summary aria-label={`Resolution chain for ${ens}`}>chain</summary>
          <ol>
            <li>
              <span className="ens-chain-label">ENS</span>
              <a href={ensAppUrl(ens!)} target="_blank" rel="noreferrer">{ens}</a>
              <span className="ens-chain-hint">Sepolia</span>
            </li>
            {evm && (
              <li>
                <span className="ens-chain-label">0x</span>
                <a href={aliasEtherscanUrl(evm)} target="_blank" rel="noreferrer"><code>{shortId(evm)}</code></a>
                <span className="ens-chain-hint">Sepolia / eip155:296</span>
              </li>
            )}
            {hedera && (
              <li>
                <span className="ens-chain-label">Hedera</span>
                <a href={hashscanAccountUrl(hedera, network)} target="_blank" rel="noreferrer"><code>{hedera}</code></a>
                <span className="ens-chain-hint">HashScan</span>
              </li>
            )}
          </ol>
        </details>
      )}
    </span>
  );
}
