// Remote MCP (Streamable HTTP, stateless): search_services, call_service, wallet_status.
// Auth v1: per-account bearer token. The profile is resolved per request; keys never leave the signer.
import type express from "express";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { searchListings } from "./catalog.ts";
import { PUBLIC_URL } from "../../../packages/shared/src/pins.ts";
import { PolicyError } from "./policy.ts";
import { callService, profileByToken, walletStatus, type Profile } from "./signer.ts";

const ok = (v: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(v, null, 2) }] });
const err = (e: unknown) => ({
  isError: true,
  content: [{ type: "text" as const, text: JSON.stringify({ error: e instanceof PolicyError ? e.code : "error", message: (e as Error).message }) }],
});
const safe = <A extends unknown[]>(fn: (...a: A) => Promise<unknown>) => async (...a: A) => { try { return ok(await fn(...a)); } catch (e) { return err(e); } };

function buildServer(profile: Profile) {
  const s = new McpServer({ name: "h402", version: "0.1.0" });

  s.registerTool("search_services", {
    description: "Search paid HTTP services (x402 on Hedera testnet, priced in USDC). Returns serviceId, price, input JSON schema.",
    inputSchema: { query: z.string().describe("keywords, e.g. 'knowledge search'"), max_price: z.number().positive().optional().describe("max price per call in USD") },
  }, safe(async ({ query, max_price }) => searchListings(query || undefined, max_price)));

  s.registerTool("call_service", {
    description: "Call a paid service and pay from your wallet. Policy checks run before signing; budget is reserved atomically. " +
      "Retrying with the same idempotency_key never pays twice. Returns the service result plus a receipt with HashScan link.",
    inputSchema: {
      service_id: z.string(),
      input: z.record(z.string(), z.unknown()).describe("JSON body matching the service inputSchema"),
      max_price: z.number().positive().describe("max USD you accept for this call"),
      idempotency_key: z.string().max(128).optional().describe("reuse to retry the same purchase safely"),
    },
  }, safe(async ({ service_id, input, max_price, idempotency_key }) => callService(profile, service_id, input, max_price, idempotency_key)));

  s.registerTool("wallet_status", {
    description: "Your agent wallet: Hedera account id, USDC balance, budget (limit/spent/reserved), funding instructions.",
    inputSchema: {},
  }, safe(async () => walletStatus(profile)));

  return s;
}

export const bearer = (req: express.Request) => req.get("authorization")?.match(/^Bearer (.+)$/)?.[1];

export function mountMcp(app: express.Express) {
  app.post("/mcp", async (req, res) => {
    const profile = await profileByToken(bearer(req));
    if (!profile) {
      res.status(401).set("WWW-Authenticate", `Bearer resource_metadata="${PUBLIC_URL}/.well-known/oauth-protected-resource"`)
        .json({ error: "unauthorized" });
      return;
    }
    const server = buildServer(profile);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => { transport.close(); server.close(); });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  });
  const notAllowed = (_req: express.Request, res: express.Response) => { res.status(405).set("Allow", "POST").end(); };
  app.get("/mcp", notAllowed);
  app.delete("/mcp", notAllowed);
}
