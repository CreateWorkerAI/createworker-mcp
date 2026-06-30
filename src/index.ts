#!/usr/bin/env node
// CreateWorker MCP server — stdio transport (for Claude Code, Claude Desktop, Cursor, …).
// Run: CREATEWORKER_API_KEY=cw_live_… npx -y @createworker/mcp
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CreateWorker } from "@createworker/sdk";
import { buildTools } from "./tools.js";

async function main() {
  const apiKey = process.env.CREATEWORKER_API_KEY;
  if (!apiKey) {
    console.error("[createworker-mcp] CREATEWORKER_API_KEY is required (a cw_live_… or cw_test_… key).");
    process.exit(1);
  }
  const cw = new CreateWorker({
    apiKey,
    baseUrl: process.env.CREATEWORKER_BASE_URL || "https://www.createworker.com",
  });

  const server = new McpServer({ name: "createworker", version: "1.0.0" });
  for (const t of buildTools(cw)) {
    server.registerTool(
      t.name,
      { title: t.title, description: t.description, inputSchema: t.inputSchema },
      // The SDK validates args against inputSchema before calling; shapes match our handler.
      t.handler as never
    );
  }

  await server.connect(new StdioServerTransport());
  console.error("[createworker-mcp] running on stdio");
}

main().catch((err) => {
  console.error("[createworker-mcp] fatal:", err);
  process.exit(1);
});
