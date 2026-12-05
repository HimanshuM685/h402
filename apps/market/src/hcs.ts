// Outbox -> HCS publisher. Runs after commit; retries with exponential backoff from the last attempt;
// gives up after MAX_ATTEMPTS (row keeps last_error for inspection). Never touches payment code.
import { Client, PrivateKey, TopicMessageSubmitTransaction } from "@hiero-ledger/sdk";
import { sql } from "../../../packages/shared/src/db.ts";
import { encodeEvent, HCS_MAX_ATTEMPTS as MAX_ATTEMPTS, onEnqueue, type HcsEvent } from "../../../packages/shared/src/events.ts";

// No polling: Neon bills compute while the database is awake, so the worker only runs when kicked
// (an enqueue in this process, boot, or a DB-backed request; see index.ts) and re-arms only while rows are pending.
let client: Client | undefined;
let topic: string | undefined;
let submitKey: PrivateKey | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
let due = Infinity;     // when the armed timer fires
let draining = false;
let again = false;
let lastEnqueue = 0;    // an enqueue just before a drain may not have committed yet when that drain reads

/** Drain the outbox soon (default 2 s, so a just-committed transaction is visible). Cheap to call often. */
export function kickHcs(delayMs = 2000) {
  if (!client) return;
  if (draining) { again = true; return; }
  const at = Date.now() + delayMs;
  if (timer && due <= at) return;
  clearTimeout(timer);
  due = at;
  timer = setTimeout(drain, delayMs);
}

async function drain() {
  timer = undefined; due = Infinity; draining = true; again = false;
  const startedAt = Date.now();
  let retryInMs: number | undefined;
  try {
    for (let rows; (rows = await dueRows()).length;) for (const row of rows) await publish(row);
    // Rows waiting out a retry backoff (or committed after the last read): wake once when the earliest is due.
    // Nothing pending: stay asleep.
    const [next] = await sql`SELECT extract(epoch FROM min(coalesce(last_attempt_at + least(power(2, attempts) * 5, 600) * interval '1 second', now())) - now()) AS s
      FROM outbox WHERE published_at IS NULL AND attempts < ${MAX_ATTEMPTS}`;
    if (next?.s != null) retryInMs = Math.max(1000, Number(next.s) * 1000);
  } catch (e) { console.error("hcs drain:", (e as Error).message); }
  finally { draining = false; }
  if (again || lastEnqueue > startedAt - 5000) kickHcs(); // one more pass picks up late commits, then sleeps
  else if (retryInMs !== undefined) kickHcs(retryInMs);
}

const dueRows = () => sql`SELECT * FROM outbox WHERE published_at IS NULL AND attempts < ${MAX_ATTEMPTS}
  AND (last_attempt_at IS NULL OR last_attempt_at + least(power(2, attempts) * 5, 600) * interval '1 second' <= now())
  ORDER BY created_at LIMIT 10`;

async function publish(row: any) {
  let message: string;
  try {
    if (row.payload.type === "agent.identity.published" && row.payload.topicId !== topic) {
      throw new Error("Identity was queued for a different HCS topic.");
    }
    message = encodeEvent(row.payload as HcsEvent);
  }
  catch (e) { // permanent: never retry
    await sql`UPDATE outbox SET attempts = ${MAX_ATTEMPTS}, last_attempt_at = now(), last_error = ${(e as Error).message} WHERE event_id = ${row.event_id}`;
    return;
  }
  try {
    let tx = new TopicMessageSubmitTransaction().setTopicId(topic!).setMessage(message).freezeWith(client!);
    if (submitKey) tx = await tx.sign(submitKey);
    // ponytail: consensus timestamp not fetched here (record query costs a fee); verify-hcs reads it from the mirror.
    const rc = await (await tx.execute(client!)).getReceipt(client!);
    const seq = rc.topicSequenceNumber?.toString();
    if (!seq || seq === "0") throw new Error("HCS receipt did not include a topic sequence number.");
    await sql`UPDATE outbox SET published_at = now(), seq = ${seq},
      attempts = attempts + 1, last_attempt_at = now(), last_error = NULL WHERE event_id = ${row.event_id}`;
    console.log(`hcs: ${(row.payload as HcsEvent).type} seq=${seq}`);
  } catch (e) {
    await sql`UPDATE outbox SET attempts = attempts + 1, last_attempt_at = now(), last_error = ${(e as Error).message} WHERE event_id = ${row.event_id}`;
    console.error(`hcs publish failed for ${row.event_id}:`, (e as Error).message);
  }
}

export function startHcsWorker() {
  topic = process.env.HCS_TOPIC_ID;
  if (!topic) { console.warn("HCS_TOPIC_ID unset: outbox events stay unpublished"); return; }
  client = Client.forTestnet().setOperator(process.env.OPERATOR_ID!, PrivateKey.fromStringECDSA(process.env.OPERATOR_KEY!));
  submitKey = process.env.HCS_SUBMIT_KEY ? PrivateKey.fromStringECDSA(process.env.HCS_SUBMIT_KEY) : undefined;
  onEnqueue(() => { lastEnqueue = Date.now(); kickHcs(); });
  kickHcs(0); // publish whatever an earlier run left
}
