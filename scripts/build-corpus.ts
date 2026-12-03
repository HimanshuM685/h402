// Fetch public Hedera + x402 docs (markdown), chunk them, write apps/supplier/corpus.json.
import { writeFileSync } from "node:fs";

const X = "https://raw.githubusercontent.com/x402-foundation/x402/main";
const H = "https://docs.hedera.com";
const SOURCES = [
  `${X}/README.md`, `${X}/specs/x402-specification-v2.md`, `${X}/specs/schemes/exact/scheme_exact_hedera.md`,
  `${X}/specs/extensions/bazaar.md`, `${X}/specs/extensions/payment_identifier.md`, `${X}/specs/transports-v2/http.md`,
  `${X}/specs/transports-v2/mcp.md`,
  `${H}/learn/getting-started/what-is-hedera.md`, `${H}/learn/core-concepts/mirror-nodes.md`,
  `${H}/learn/core-concepts/accounts/account-properties.md`, `${H}/learn/core-concepts/transactions/index.md`,
  `${H}/learn/core-concepts/transactions/properties.md`, `${H}/learn/core-concepts/hashgraph/index.md`,
  `${H}/hedera/core-concepts/tokens/hedera-token-service-hts-native-tokenization.md`, `${H}/hedera/sdks-and-apis/rest-api.md`,
  `${H}/solutions/finance/hcs-audit-trail.md`, `${H}/networks/community-mirror-nodes-explorers.md`,
];

const chunks: { id: number; source: string; heading: string; text: string }[] = [];
for (const source of SOURCES) {
  const r = await fetch(source);
  if (!r.ok) { console.warn(`skip ${r.status} ${source}`); continue; }
  let heading = "";
  let buf = "";
  const flush = () => { if (buf.trim().length > 80) chunks.push({ id: chunks.length, source, heading, text: buf.trim() }); buf = ""; };
  for (const line of (await r.text()).split("\n")) {
    if (/^#{1,4} /.test(line)) { flush(); heading = line.replace(/^#+ /, ""); }
    buf += line + "\n";
    if (buf.length > 1200) flush();
  }
  flush();
}
writeFileSync(new URL("../apps/supplier/corpus.json", import.meta.url), JSON.stringify(chunks));
console.log(`${chunks.length} chunks from ${SOURCES.length} sources`);
