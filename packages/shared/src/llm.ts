// OpenRouter chat call. Returns text plus usage and provider-reported cost (USD) for the ledger.
export type LlmResult = { text: string; model: string; promptTokens: number; completionTokens: number; costUsd: number | null };

export async function chat(opts: {
  system: string; user: string; model?: string; jsonSchema?: { name: string; schema: Record<string, unknown> }; maxTokens?: number;
}): Promise<LlmResult> {
  const model = opts.model ?? (process.env.LLM_MODEL || "~google/gemini-flash-latest"); // alias tracks the current Flash; pinned ids get retired
  const r = await fetch("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    headers: { authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`, "content-type": "application/json" },
    signal: AbortSignal.timeout(90_000),
    body: JSON.stringify({
      model,
      max_tokens: opts.maxTokens ?? 1500,
      usage: { include: true },
      messages: [{ role: "system", content: opts.system }, { role: "user", content: opts.user }],
      ...(opts.jsonSchema ? { response_format: { type: "json_schema", json_schema: { ...opts.jsonSchema, strict: true } } } : {}),
    }),
  });
  if (!r.ok) throw new Error(`openrouter HTTP ${r.status}: ${(await r.text()).slice(0, 300)}`);
  const j: any = await r.json();
  return {
    text: j.choices?.[0]?.message?.content ?? "",
    model: j.model ?? model,
    promptTokens: j.usage?.prompt_tokens ?? 0,
    completionTokens: j.usage?.completion_tokens ?? 0,
    costUsd: typeof j.usage?.cost === "number" ? j.usage.cost : null,
  };
}
