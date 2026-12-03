// Read the marketplace topic from the mirror node and check every payment.settled against the ledger.
// Usage: pnpm verify:hcs [topicId]   (exit 1 on any mismatch or sequence gap)
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { mirror, getTx } from "../packages/shared/src/mirror.ts";
import { hashscanTx } from "../packages/shared/src/pins.ts";

export type TopicMsg = { seq: number; ts: string; event: any };

export async function readTopic(topic: string): Promise<TopicMsg[]> {
  const out: TopicMsg[] = [];
  let next: string | undefined = `/api/v1/topics/${topic}/messages?limit=100&order=asc`;
  while (next) {
    const page: any = await mirror(next);
    for (const m of page?.messages ?? []) {
      let event: any;
      try { event = JSON.parse(Buffer.from(m.message, "base64").toString("utf8")); } catch { event = { type: "unparseable" }; }
      out.push({ seq: m.sequence_number, ts: m.consensus_timestamp, event });
    }
    next = page?.links?.next ?? undefined;
  }
  return out;
}

/** Check one payment.settled event against the consensus record. Returns problems (empty = match). */
export async function checkPayment(e: any, payee?: string): Promise<string[]> {
  const t = await getTx(e.txId);
  if (!t) return ["transaction not found on mirror"];
  const problems: string[] = [];
  if (t.result !== "SUCCESS") problems.push(`result ${t.result}`);
  const moves = (t.token_transfers ?? []).filter((x: any) => x.token_id === e.asset);
  const credit = moves.filter((x: any) => x.amount > 0);
  const debit = moves.filter((x: any) => x.amount < 0);
  if (credit.length !== 1 || String(credit[0].amount) !== String(e.amount)) problems.push(`credit ${JSON.stringify(credit)} != ${e.amount}`);
  if (debit.length !== 1 || String(-debit[0].amount) !== String(e.amount)) problems.push(`debit ${JSON.stringify(debit)} != ${e.amount}`);
  if (payee && credit[0]?.account !== payee) problems.push(`payee ${credit[0]?.account} != listing payTo ${payee}`);
  return problems;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const topic = process.argv[2] ?? process.env.HCS_TOPIC_ID;
  if (!topic) throw new Error("usage: verify-hcs <topicId>");
  const msgs = await readTopic(topic);
  const seen = new Set<string>();
  let bad = 0;
  msgs.forEach((m, i) => { if (i > 0 && m.seq !== msgs[i - 1].seq + 1) { bad++; console.log(`GAP between seq ${msgs[i - 1].seq} and ${m.seq}`); } });
  for (const m of msgs) {
    if (seen.has(m.event.eventId)) { console.log(`dup   #${m.seq} ${m.event.type} ${m.event.eventId} (collapsed)`); continue; }
    seen.add(m.event.eventId);
    if (m.event.type !== "payment.settled") { console.log(`ok    #${m.seq} ${m.event.type} listing=${m.event.listingId} v${m.event.version ?? ""}`); continue; }
    const problems = await checkPayment(m.event);
    if (problems.length) bad++;
    console.log(`${problems.length ? "BAD  " : "ok   "} #${m.seq} payment ${m.event.amount} ${m.event.asset} ${hashscanTx(m.event.txId)} ${problems.join("; ")}`);
  }
  console.log(`\n${msgs.length} messages, ${seen.size} unique events, ${bad} problems. Topic: https://hashscan.io/testnet/topic/${topic}`);
  process.exit(bad ? 1 : 0);
}
