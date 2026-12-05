import type { Audit } from "../lib/audit";

export function AuditTrail({ audit }: { audit: Audit | null }) {
  if (!audit?.topicId) return null;
  return (
    <aside className="audit-trail" aria-label="Audit trail">
      <span className="audit-label">Audit trail</span>
      <span>Every listing change and settlement is posted to Hedera Consensus Service topic <code>{audit.topicId}</code>
        {audit.lastSequence !== null && <> · {audit.lastSequence.toLocaleString("en-US")} messages</>}.</span>
      <a href={audit.hashscanTopicUrl!} target="_blank" rel="noreferrer">View on HashScan</a>
    </aside>
  );
}
