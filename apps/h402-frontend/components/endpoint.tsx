import { LocalStatus } from "./local-status";
import Link from "next/link";
import { bazaarUrl } from "../lib/bazaar";
import { displayPath, endpointTitle, listingPrice, localAgentHref, merchantProfileHref, networkLabel, offerLabel, walletExplorer, type Listing } from "../lib/catalog";
import { agentHref, shortId } from "../lib/ens";
import { CopyButton } from "./copy-button";
import { EnsIdentity } from "./ens-identity";
import { ChevronIcon } from "./icons";

export function Endpoint({
  listing, showMerchant = true, ensAlias, ensVerified,
}: { listing: Listing; showMerchant?: boolean; ensAlias?: string | null; ensVerified?: boolean | null }) {
  const local = listing.local;
  const name = endpointTitle(listing);
  const explorer = walletExplorer(listing.network, listing.payTo);
  const network = listing.network === "hedera:mainnet" ? "mainnet" : "testnet";

  return (
    <details className="endpoint">
      <summary className={showMerchant ? "catalog-grid endpoint-summary" : "catalog-grid endpoint-summary merchant-endpoint-grid"}>
        <div className="endpoint-name">
          <span className="endpoint-title">{name}</span>
          {local && <LocalStatus local={local} />}
          <span className="endpoint-description">{listing.description}</span>
          <span className="mobile-route"><span className="method-tag">{listing.method}</span><code title={listing.url}>{displayPath(listing)}</code></span>
        </div>
        <div className="endpoint-route"><span className="method-tag">{listing.method}</span><code title={listing.url}>{displayPath(listing)}</code></div>
        {showMerchant && (
          <div className="endpoint-merchant">
            <span>{listing.merchant}{local?.agentId && <span className="endpoint-publisher-type">Agent</span>}</span>
            {/* plain text here: links inside <summary> are nested interactive content; the linked identity is in the details */}
            <span className="ens-identity ens-compact"><code className="ens-fallback" title={listing.payTo}>{listing.ensName ?? shortId(listing.payTo)}</code>{listing.ensName && ensVerified && <span className="ens-verified" aria-label="verified">✓</span>}</span>
          </div>
        )}
        <div className="endpoint-price">{listingPrice(listing)}</div>
        <ChevronIcon className="row-chevron" width="17" height="17" />
      </summary>
      <div className="endpoint-details">
        <div className="detail-grid">
          <div className="detail-item">
            <h3>Endpoint URL</h3>
            <div className="detail-value"><code>{listing.url}</code><CopyButton value={listing.url} label={`Copy endpoint URL for ${name}`} /></div>
          </div>
          <div className="detail-item">
            <h3>Payout wallet</h3>
            <div className="detail-value">
              <EnsIdentity name={listing.ensName} account={listing.payTo} alias={ensAlias} verified={ensVerified} network={network} compact={false} />
              <CopyButton value={listing.payTo} label={`Copy payout wallet for ${name}`} />
            </div>
            <div className="detail-links">
              {showMerchant && (local?.agentId
                ? <Link href={localAgentHref(local.agentId)}>View agent profile</Link>
                : <Link href={merchantProfileHref(listing.network, listing.payTo)}>View merchant profile</Link>)}
              {explorer && <a href={explorer} target="_blank" rel="noreferrer">View on HashScan</a>}
              {listing.ensName && <Link href={agentHref(listing.ensName)}>ENS agent page</Link>}
            </div>
          </div>
          {listing.inputSchema != null && <div className="detail-item"><h3>Request schema</h3><pre>{JSON.stringify(listing.inputSchema, null, 2)}</pre></div>}
          {listing.outputExample != null && <div className="detail-item"><h3>Response example</h3><pre>{JSON.stringify(listing.outputExample, null, 2)}</pre></div>}
          <div className="detail-item">
            <h3>Network and availability</h3>
            <div className="detail-links">
              <span>{networkLabel(listing.network)}</span>
              {listing.bazaar && <a href={bazaarUrl}>Facilitator Bazaar</a>}
            </div>
            {local && <p className="bazaar-status">Runs on the seller’s device.
              {local.status !== "online" && local.lastOnline && <> Last online <time dateTime={local.lastOnline}>{new Date(local.lastOnline).toUTCString()}</time>.</>}
            </p>}
            <p className="bazaar-status">{local && local.status !== "online" ? "Purchases paused." : listing.serviceId.startsWith("bazaar:") ? "Listed on Bazaar. Available for discovery." : "Available through the h402 MCP."}</p>
          </div>
          {listing.bazaar && <div className="detail-item">
            <h3>Bazaar payment options</h3>
            <ul className="bazaar-offers">{listing.bazaar.offers.map(offer =>
              <li key={`${offer.asset}/${offer.amount}`}>{offerLabel(offer)}</li>)}</ul>
          </div>}
        </div>
      </div>
    </details>
  );
}
