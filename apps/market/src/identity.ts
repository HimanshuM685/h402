import type { Express } from "express";
import { sha256 } from "../../../packages/shared/src/canon.ts";
import { sql } from "../../../packages/shared/src/db.ts";
import { enqueue, HCS_MAX_ATTEMPTS, type HcsEvent } from "../../../packages/shared/src/events.ts";
import { MIRROR, PUBLIC_URL } from "../../../packages/shared/src/pins.ts";
import { agentIdentity, hederaEntityId } from "../../../packages/shared/src/uaid.ts";
import { perIp } from "./limit.ts";

const eventType = "agent.identity.published";
const eventId = (uaid: string) => sha256(`${eventType}|${uaid}`);
export const identityTopic = () => {
  const topic = process.env.HCS_TOPIC_ID;
  return topic && hederaEntityId.test(topic) ? topic : null;
};

async function publication(uaid: string) {
  const [row] = await sql`SELECT payload->>'topicId' AS topic, seq::text, attempts
    FROM outbox WHERE event_id = ${eventId(uaid)}`;
  return row;
}

export async function identityStatus(account: string) {
  const { uaid } = agentIdentity(account);
  const row = await publication(uaid);
  const publicationStatus = !row ? "private" : row.seq ? "published" : row.attempts >= HCS_MAX_ATTEMPTS ? "failed" : "pending";
  return {
    uaid,
    publication: publicationStatus,
    canPublish: identityTopic() !== null,
    publicUrl: row?.seq ? new URL(`/agents/${account}`, PUBLIC_URL).href : null,
  } as const;
}

/** One consented HCS announcement per UAID. The outbox retries and keeps the consensus sequence. */
export async function publishIdentity(account: string, topicId: string) {
  const { uaid } = agentIdentity(account);
  const event = { v: 1, type: eventType, eventId: eventId(uaid), accountId: account, uaid, topicId, ts: new Date().toISOString() } satisfies HcsEvent;
  await sql.begin(async tx => {
    // An explicit owner retry can restart an exhausted job, including after a topic change.
    await tx`UPDATE outbox SET payload = ${tx.json(event)}, attempts = 0, last_attempt_at = NULL, last_error = NULL
      WHERE event_id = ${event.eventId} AND published_at IS NULL AND attempts >= ${HCS_MAX_ATTEMPTS}`;
    await enqueue(tx, event);
  });
  return identityStatus(account);
}

export function mountIdentityResolver(app: Express) {
  app.get("/agents/:account", perIp(60, 60_000), async (req, res) => {
    const { account } = req.params;
    if (typeof account !== "string" || !hederaEntityId.test(account)) {
      res.status(400).json({ error: "Expected a Hedera account ID." }); return;
    }
    const { uaid, data } = agentIdentity(account);
    const row = await publication(uaid);
    if (!row?.seq) { res.status(404).json({ resolved: false, error: "No published identity for this account." }); return; }
    res.json({
      id: uaid,
      resolved: true,
      accountId: account,
      agentData: data,
      service: [{ type: "MCPService", serviceEndpoint: new URL("/mcp", PUBLIC_URL).href }],
      attestation: {
        topicId: row.topic,
        sequence: row.seq,
        hashscanUrl: `https://hashscan.io/testnet/topic/${row.topic}`,
        mirrorMessageUrl: `${MIRROR}/api/v1/topics/${row.topic}/messages/${row.seq}`,
      },
    });
  });
}
