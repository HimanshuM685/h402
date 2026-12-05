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
    expect(tools.map(t => t.name).sort()).toEqual(["discover_facilitator_services", "get_h402_docs", "resolve_agent", "search_services", "uniswap_quote"]);
    await client.close();
  });
});
