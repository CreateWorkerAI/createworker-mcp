// Stateless JSON-RPC 2.0 handler implementing the MCP wire protocol over a single request/response
// (Streamable HTTP, no sessions/SSE). Reused by the hosted CreateWorker /api/mcp endpoint. Imports
// ONLY the SDK + zod + the tool registry — NOT @modelcontextprotocol/sdk — so embedding it does not
// pull heavy server deps into the host bundle.
import { z } from "zod";
import type { CreateWorker } from "@createworker/sdk";
import { buildTools, type ToolDef } from "./tools.js";

const PROTOCOL_VERSION = "2025-06-18";
const SERVER_INFO = { name: "createworker", version: "1.0.0" };

interface JsonRpcRequest { jsonrpc: "2.0"; id?: string | number | null; method: string; params?: Record<string, unknown> }
type JsonRpcResponse = { jsonrpc: "2.0"; id: string | number | null; result: unknown } | { jsonrpc: "2.0"; id: string | number | null; error: { code: number; message: string; data?: unknown } };

function toolsListPayload(tools: ToolDef[]) {
  return {
    tools: tools.map((t) => ({
      name: t.name,
      title: t.title,
      description: t.description,
      inputSchema: z.toJSONSchema(z.object(t.inputSchema)),
    })),
  };
}

async function dispatch(cw: CreateWorker, tools: ToolDef[], reqMsg: JsonRpcRequest): Promise<JsonRpcResponse | null> {
  const id = reqMsg.id ?? null;
  const reply = (result: unknown): JsonRpcResponse => ({ jsonrpc: "2.0", id, result });
  const fail = (code: number, message: string): JsonRpcResponse => ({ jsonrpc: "2.0", id, error: { code, message } });

  switch (reqMsg.method) {
    case "initialize":
      return reply({
        protocolVersion: (reqMsg.params?.protocolVersion as string) || PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: SERVER_INFO,
        instructions: "CreateWorker MCP server. Create and run AI workers, read deliverables, approve actions, and connect integrations.",
      });
    case "ping":
      return reply({});
    case "tools/list":
      return reply(toolsListPayload(tools));
    case "tools/call": {
      const name = reqMsg.params?.name as string;
      const args = (reqMsg.params?.arguments as Record<string, unknown>) || {};
      const tool = tools.find((t) => t.name === name);
      if (!tool) return fail(-32602, `Unknown tool: ${name}`);
      const parsed = z.object(tool.inputSchema).safeParse(args);
      if (!parsed.success) return reply({ content: [{ type: "text", text: "Invalid arguments: " + parsed.error.issues.map((i) => i.path.join(".")).join(", ") }], isError: true });
      try {
        return reply(await tool.handler(parsed.data as Record<string, unknown>));
      } catch (e) {
        return reply({ content: [{ type: "text", text: e instanceof Error ? e.message : String(e) }], isError: true });
      }
    }
    default:
      // Notifications (no id) need no response; unknown requests get a JSON-RPC error.
      if (reqMsg.id === undefined || reqMsg.id === null) return null;
      if (reqMsg.method.startsWith("notifications/")) return null;
      return fail(-32601, `Method not found: ${reqMsg.method}`);
  }
}

/**
 * Handle a single JSON-RPC message (or a batch array) for the CreateWorker MCP server.
 * Returns the JSON-RPC response object, an array for batches, or null for notification-only input.
 */
export async function handleMcpJsonRpc(cw: CreateWorker, body: unknown): Promise<JsonRpcResponse | JsonRpcResponse[] | null> {
  const tools = buildTools(cw);
  if (Array.isArray(body)) {
    const out: JsonRpcResponse[] = [];
    for (const msg of body) {
      const r = await dispatch(cw, tools, msg as JsonRpcRequest);
      if (r) out.push(r);
    }
    return out.length ? out : null;
  }
  return dispatch(cw, tools, body as JsonRpcRequest);
}

export { buildTools };
