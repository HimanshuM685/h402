// Supplier merchant: /search (docs retrieval with citations) and /extract (structured fields via LLM).
import express from "express";
import { SUPPLIER_PRICE_USD } from "../../../packages/shared/src/pins.ts";
import { readFileSync } from "node:fs";
import { marketRoutes } from "../../../packages/merchant/src/index.ts";
import { chat } from "../../../packages/shared/src/llm.ts";
import { apiHeaders, publicCors } from "../../../packages/shared/src/headers.ts";

type Chunk = { id: number; source: string; heading: string; text: string };
const corpus: Chunk[] = JSON.parse(readFileSync(new URL("../corpus.json", import.meta.url), "utf8"));

// ponytail: in-memory BM25 over ~300 chunks; swap for embeddings if ranking is poor.
const tokenize = (s: string) => s.toLowerCase().match(/[a-z0-9]{2,}/g) ?? [];
const docs = corpus.map(c => tokenize(`${c.heading} ${c.heading} ${c.text}`));
const avgLen = docs.reduce((a, d) => a + d.length, 0) / docs.length;
const df = new Map<string, number>();
for (const d of docs) for (const t of new Set(d)) df.set(t, (df.get(t) ?? 0) + 1);

export function search(query: string, k = 3) {
  const q = [...new Set(tokenize(query))];
  return docs
    .map((d, i) => {
      let score = 0;
      for (const t of q) {
        const f = d.filter(x => x === t).length;
        if (!f) continue;
        const idf = Math.log(1 + (docs.length - (df.get(t) ?? 0) + 0.5) / ((df.get(t) ?? 0) + 0.5));
        score += idf * (f * 2.2) / (f + 1.2 * (0.25 + 0.75 * d.length / avgLen));
      }
      return { i, score };
    })
    .filter(x => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, k)
    .map(({ i, score }) => ({ id: `corpus:${corpus[i].id}`, text: corpus[i].text.slice(0, 900), source: corpus[i].source, heading: corpus[i].heading, score: +score.toFixed(3) }));
}

const SCHEMAS: Record<string, { description: string; schema: Record<string, unknown> }> = {
  summary: {
    description: "title, three key points, one-sentence summary",
    schema: { type: "object", additionalProperties: false, required: ["title", "keyPoints", "summary"],
      properties: { title: { type: "string" }, keyPoints: { type: "array", items: { type: "string" } }, summary: { type: "string" } } },
  },
  requirements: {
    description: "normative requirements (MUST/SHOULD) found in a spec section",
    schema: { type: "object", additionalProperties: false, required: ["requirements"],
      properties: { requirements: { type: "array", items: { type: "object", additionalProperties: false, required: ["level", "text"],
        properties: { level: { type: "string", enum: ["MUST", "SHOULD", "MAY"] }, text: { type: "string" } } } } } },
  },
};
const ALLOWED_HOSTS = new Set(["docs.hedera.com", "raw.githubusercontent.com"]);

async function loadDocument(ref: string) {
  const m = ref.match(/^corpus:(\d+)$/);
  if (m) {
    const c = corpus[Number(m[1])];
    if (!c) throw Object.assign(new Error("unknown corpus id"), { status: 422 });
    return { text: c.text, source: c.source };
  }
  const u = URL.parse(ref);
  if (!u || u.protocol !== "https:" || !ALLOWED_HOSTS.has(u.hostname)) throw Object.assign(new Error(`documentRef must be corpus:<id> or https on ${[...ALLOWED_HOSTS].join(", ")}`), { status: 422 });
  const r = await fetch(u, { redirect: "error", signal: AbortSignal.timeout(15_000) });
  if (!r.ok) throw Object.assign(new Error(`fetch ${r.status}`), { status: 422 });
  return { text: (await r.text()).slice(0, 12_000), source: u.toString() };
}

const app = express();
app.disable("x-powered-by");
app.use(apiHeaders);
app.use(publicCors); // before the x402 middleware so preflights never hit the paywall
app.set("trust proxy", 1); // behind Nginx: x402 resource URLs must say https
app.use(express.json({ limit: "50kb" }));
app.use(marketRoutes({
  payTo: process.env.SUPPLIER_ID!,
  routes: {
    "POST /search": {
      name: "Knowledge Search",
      price: `$${SUPPLIER_PRICE_USD.toFixed(2)}`,
      description: "Knowledge search over Hedera and x402 docs: ranked passages with source citations",
      input: { query: "how does the hedera exact scheme fee payer work", k: 3 },
      inputSchema: { type: "object", properties: { query: { type: "string", minLength: 2, maxLength: 300 }, k: { type: "integer", minimum: 1, maximum: 8 } }, required: ["query"] },
      outputExample: { passages: [{ id: "corpus:12", text: "...", source: "https://...", heading: "...", score: 7.1 }] },
    },
    "POST /extract": {
      name: "Document Extract",
      price: `$${SUPPLIER_PRICE_USD.toFixed(2)}`,
      description: "Document extraction: structured JSON fields (summary | requirements) from a docs passage or allowlisted URL",
      input: { documentRef: "corpus:0", schemaId: "summary" },
      inputSchema: { type: "object", properties: { documentRef: { type: "string" }, schemaId: { type: "string", enum: Object.keys(SCHEMAS) } }, required: ["documentRef", "schemaId"] },
      outputExample: { schemaId: "summary", source: "https://...", fields: { title: "...", keyPoints: ["..."], summary: "..." } },
    },
  },
}));

const fail = (res: express.Response, e: unknown) => {
  const status = (e as { status?: number } | null)?.status;
  if (status && status < 500) return void res.status(status).json({ error: (e as Error).message });
  console.error("supplier request failed:", e instanceof Error ? e.stack : e);
  res.status(502).json({ error: "The supplier could not complete the request. You were not charged." });
};

app.post("/search", (req, res) => {
  const { query, k } = req.body ?? {};
  if (typeof query !== "string" || query.length < 2) return void res.status(422).json({ error: "query required" });
  res.json({ query, passages: search(query.slice(0, 300), Math.max(1, Math.min(Math.trunc(Number(k)) || 3, 8))) });
});

app.post("/extract", async (req, res) => {
  try {
    const { documentRef, schemaId } = req.body ?? {};
    const s = SCHEMAS[schemaId];
    if (!s || typeof documentRef !== "string") return void res.status(422).json({ error: "documentRef and schemaId required" });
    const doc = await loadDocument(documentRef);
    const out = await chat({
      system: `Extract ${s.description} from the document. Use only facts stated in it. Return JSON matching the schema.`,
      user: doc.text, jsonSchema: { name: schemaId, schema: s.schema }, maxTokens: 800,
    });
    res.json({ schemaId, source: doc.source, fields: JSON.parse(out.text) });
  } catch (e) { fail(res, e); } // non-2xx => x402 middleware does not settle
});

const port = Number(process.env.SUPPLIER_PORT ?? 4021);
app.listen(port, () => console.log(`supplier on :${port}, payTo ${process.env.SUPPLIER_ID}, ${corpus.length} chunks`));
