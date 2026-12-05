import { describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { buildServer } from "../apps/market/src/mcp.ts";

describe("public MCP", () => {
  it("lists only read-only tools without a profile", async () => {
    const [a, b] = InMemoryTransport.createLinkedPair();
    const server = buildServer();
    await server.connect(a);
    const client = new Client({ name: "test", version: "0" });
    await client.connect(b);
    const { tools } = await client.listTools();
    expect(tools.map(t => t.name).sort()).toEqual(["call_service", "discover_facilitator_services", "get_h402_docs", "resolve_agent", "search_services", "uniswap_quote"]);
    expect(tools.filter(t => t.name !== "get_h402_docs").every(t => t.annotations?.readOnlyHint)).toBe(true);
    // call_service is a stub here: it pays nothing and says how to sign in.
    const r = await client.callTool({ name: "call_service", arguments: { service: "1", input: {}, max_price: 1 } });
    expect(r.isError).toBe(true);
    expect(JSON.parse((r.content as any)[0].text)).toMatchObject({ error: "sign_in_required" });
    await client.close();
  });
});
