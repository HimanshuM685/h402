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

  it("introduces paid agent services on connect and serves the guide and prompt", async () => {
    const [a, b] = InMemoryTransport.createLinkedPair();
    const server = buildServer();
    await server.connect(a);
    const client = new Client({ name: "test", version: "0" });
    await client.connect(b);
    try {
      expect(client.getInstructions()).toContain("build a paid agent service");
      expect(client.getInstructions()).toContain("topic=agent-economics");
      const uri = "h402://docs/v1/agent-economics";
      const { resources } = await client.listResources();
      expect(resources.map(resource => resource.uri)).toContain(uri);
      const docs = await client.readResource({ uri });
      const guide = docs.contents[0].text;
      expect(guide).toContain("0.075 USDC in x402 margin");
      expect(guide).toContain("60-second connector execution cap");
      const tool = await client.callTool({ name: "get_h402_docs", arguments: { topic: "agent-economics" } });
      expect(tool.content).toEqual([{ type: "text", text: guide }]);
      const { prompts } = await client.listPrompts();
      expect(prompts.map(prompt => prompt.name)).toContain("build_paid_agent");
      const prompt = await client.getPrompt({ name: "build_paid_agent" });
      expect(prompt.messages[0].content).toMatchObject({ type: "text", text: expect.stringContaining(guide) });
    } finally {
      await client.close();
    }
  });
});
