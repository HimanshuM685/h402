// An agent buying through the h402 market with its own bearer token (call_service by listing id, else call_url).
export type MarketBuy = (args: {
  serviceId?: string;
  url?: string;
  method?: string;
  input: unknown;
  maxPrice: number;
  idempotencyKey: string;
}) => Promise<any>;

export function marketClient(base: string, token: string) {
  async function market(path: string, body?: unknown) {
    const r = await fetch(`${base}${path}`, {
      method: body ? "POST" : "GET",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(120_000),
    });
    const j: any = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`market ${path}: ${j.error ?? r.status}`);
    return j;
  }
  const marketBuy: MarketBuy = async args => {
    if (args.serviceId) {
      return market("/api/call_service", {
        service_id: args.serviceId, input: args.input, max_price: args.maxPrice, idempotency_key: args.idempotencyKey,
      });
    }
    if (!args.url) throw new Error("serviceId or url required");
    return market("/api/call_url", {
      url: args.url, method: args.method ?? "POST", input: args.input,
      max_price: args.maxPrice, idempotency_key: args.idempotencyKey,
    });
  };
  return { market, marketBuy };
}
