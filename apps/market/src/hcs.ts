// Outbox -> HCS publisher. Runs after commit; retries with exponential backoff from the last attempt;
// gives up after MAX_ATTEMPTS (row keeps last_error for inspection). Never touches payment code.
import { Client, PrivateKey, TopicMessageSubmitTransaction } from "@hiero-ledger/sdk";
import { sql } from "../../../packages/shared/src/db.ts";
import { encodeEvent, type HcsEvent } from "../../../packages/shared/src/events.ts";

const MAX_ATTEMPTS = 12;

export function startHcsWorker(intervalMs = 3000) {
  const topic = process.env.HCS_TOPIC_ID;
  if (!topic) { console.warn("HCS_TOPIC_ID unset: outbox events stay unpublished"); return; }
  const client = Client.forTestnet().setOperator(process.env.OPERATOR_ID!, PrivateKey.fromStringECDSA(process.env.OPERATOR_KEY!));
  const submitKey = process.env.HCS_SUBMIT_KEY ? PrivateKey.fromStringECDSA(process.env.HCS_SUBMIT_KEY) : undefined;

  const tick = async () => {
    const rows = await sql`SELECT * FROM outbox WHERE published_at IS NULL AND attempts < ${MAX_ATTEMPTS}
      AND (last_attempt_at IS NULL OR last_attempt_at + least(power(2, attempts) * 5, 600) * interval '1 second' <= now())
      ORDER BY created_at LIMIT 10`;
    for (const row of rows) {
      let message: string;
      try { message = encodeEvent(row.payload as HcsEvent); }
      catch (e) { // permanent: never retry
        await sql`UPDATE outbox SET attempts = ${MAX_ATTEMPTS}, last_attempt_at = now(), last_error = ${(e as Error).message} WHERE event_id = ${row.event_id}`;
        continue;
      }
      try {
        let tx = new TopicMessageSubmitTransaction().setTopicId(topic).setMessage(message).freezeWith(client);
        if (submitKey) tx = await tx.sign(submitKey);
        // ponytail: consensus timestamp not fetched here (record query costs a fee); verify-hcs reads it from the mirror.
        const rc = await (await tx.execute(client)).getReceipt(client);
        await sql`UPDATE outbox SET published_at = now(), seq = ${rc.topicSequenceNumber?.toString() ?? null},
          attempts = attempts + 1, last_attempt_at = now(), last_error = NULL WHERE event_id = ${row.event_id}`;
        console.log(`hcs: ${(row.payload as HcsEvent).type} seq=${rc.topicSequenceNumber}`);
      } catch (e) {
        await sql`UPDATE outbox SET attempts = attempts + 1, last_attempt_at = now(), last_error = ${(e as Error).message} WHERE event_id = ${row.event_id}`;
        console.error(`hcs publish failed for ${row.event_id}:`, (e as Error).message);
      }
    }
  };
  const loop = () => tick().catch(e => console.error("hcs tick:", e.message)).finally(() => setTimeout(loop, intervalMs));
  loop();
}
