// The single source of truth for CreateWorker MCP tools. Each tool is a thin wrapper over the
// official @createworker/sdk. This module imports ONLY the SDK + zod (no MCP SDK / stdio), so it
// is safe to reuse inside a hosted HTTP handler without pulling heavy server deps into that bundle.
import { z } from "zod";
import type { CreateWorker } from "@createworker/sdk";

export type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

export interface ToolDef {
  name: string;
  title: string;
  description: string;
  inputSchema: z.ZodRawShape;
  handler: (args: Record<string, unknown>) => Promise<ToolResult>;
}

const ok = (data: unknown): ToolResult => ({
  content: [{ type: "text", text: typeof data === "string" ? data : JSON.stringify(data, null, 2) }],
});

// Build the full tool set bound to an SDK client. Errors thrown by handlers are converted to
// MCP `isError` results by the transport layer (stdio server or the HTTP handler).
export function buildTools(cw: CreateWorker): ToolDef[] {
  const s = (d: string) => z.string().describe(d);
  return [
    {
      name: "account_get",
      title: "Get account",
      description: "Get the API key's organization and credit wallet balance.",
      inputSchema: {},
      handler: async () => ok(await cw.account.get()),
    },
    {
      name: "usage_list",
      title: "List usage",
      description: "List recent credit usage ledger entries (paginated).",
      inputSchema: { cursor: z.string().optional(), limit: z.number().int().min(1).max(100).optional() },
      handler: async (a) => ok(await cw.account.usage({ cursor: a.cursor as string, limit: a.limit as number })),
    },
    {
      name: "workers_list",
      title: "List workers",
      description: "List the org's AI workers. Use a worker's id to create tasks for it.",
      inputSchema: { status: z.enum(["ACTIVE", "PAUSED", "ARCHIVED"]).optional(), cursor: z.string().optional(), limit: z.number().int().min(1).max(100).optional() },
      handler: async (a) => ok(await cw.workers.list({ status: a.status as "ACTIVE" | "PAUSED" | "ARCHIVED", cursor: a.cursor as string, limit: a.limit as number })),
    },
    {
      name: "worker_get",
      title: "Get worker",
      description: "Get one worker by id (role, status, autonomy level).",
      inputSchema: { workerId: s("the worker id") },
      handler: async (a) => ok(await cw.workers.get(a.workerId as string)),
    },
    {
      name: "worker_create",
      title: "Create worker",
      description: "Create a worker. roleKey is a CreateWorker role (e.g. OPERATIONS_ASSISTANT, CUSTOMER_SUPPORT_AGENT, RESEARCH_ANALYST). Autonomy defaults per role. Set externalExecutor:true to have an external runner execute its tasks (held as ASSIGNED) instead of CreateWorker's models.",
      inputSchema: { name: s("display name"), roleKey: s("role key, e.g. OPERATIONS_ASSISTANT"), externalExecutor: z.boolean().optional() },
      handler: async (a) => ok(await cw.workers.create({ name: a.name as string, roleKey: a.roleKey as string, externalExecutor: a.externalExecutor as boolean | undefined })),
    },
    {
      name: "worker_update",
      title: "Update worker",
      description: "Update a worker's name, status, and/or externalExecutor flag (mark it as run by an external runner).",
      inputSchema: { workerId: s("the worker id"), name: z.string().optional(), status: z.enum(["ACTIVE", "PAUSED", "ARCHIVED"]).optional(), externalExecutor: z.boolean().optional() },
      handler: async (a) => ok(await cw.workers.update(a.workerId as string, { name: a.name as string, status: a.status as "ACTIVE" | "PAUSED" | "ARCHIVED", externalExecutor: a.externalExecutor as boolean })),
    },
    {
      name: "worker_delete",
      title: "Archive worker",
      description: "Archive (soft-delete) a worker.",
      inputSchema: { workerId: s("the worker id") },
      handler: async (a) => ok(await cw.workers.delete(a.workerId as string)),
    },
    {
      name: "tasks_list",
      title: "List tasks",
      description: "List tasks, optionally filtered by worker or status. External runners poll status=\"ASSIGNED\" (optionally with workerId) for work to claim.",
      inputSchema: { workerId: z.string().optional(), status: z.string().optional(), cursor: z.string().optional(), limit: z.number().int().min(1).max(100).optional() },
      handler: async (a) => ok(await cw.tasks.list({ workerId: a.workerId as string, status: a.status as never, cursor: a.cursor as string, limit: a.limit as number })),
    },
    {
      name: "task_get",
      title: "Get task",
      description: "Get full task detail: status, proposals, approvals, executions, deliverables.",
      inputSchema: { taskId: s("the task id") },
      handler: async (a) => ok(await cw.tasks.get(a.taskId as string)),
    },
    {
      name: "task_create",
      title: "Create task",
      description: "Create a task for a worker. Runs asynchronously — then poll with task_get or use task_wait. Writes stay approval-gated unless the worker auto-executes.",
      inputSchema: { workerId: s("the worker id"), title: s("short task title"), description: z.string().optional(), payload: z.record(z.string(), z.unknown()).optional() },
      handler: async (a) => ok(await cw.tasks.create({ workerId: a.workerId as string, title: a.title as string, description: a.description as string, payload: a.payload as Record<string, unknown> })),
    },
    {
      name: "task_cancel",
      title: "Cancel task",
      description: "Cancel a task that has not yet executed.",
      inputSchema: { taskId: s("the task id") },
      handler: async (a) => ok(await cw.tasks.cancel(a.taskId as string)),
    },
    {
      name: "task_wait",
      title: "Wait for task",
      description: "Poll a task until it reaches a terminal or actionable status (PROPOSED, COMPLETED, FAILED, …) or the timeout. Returns the final task detail.",
      inputSchema: { taskId: s("the task id"), timeoutMs: z.number().int().min(1000).max(600000).optional() },
      handler: async (a) => ok(await cw.tasks.waitForTask(a.taskId as string, { timeoutMs: (a.timeoutMs as number) ?? 120000 })),
    },
    {
      name: "task_deliverables",
      title: "Get task deliverables",
      description: "List the deliverables a task produced (the worker's output content).",
      inputSchema: { taskId: s("the task id") },
      handler: async (a) => ok(await cw.tasks.deliverables(a.taskId as string)),
    },
    {
      name: "task_claim",
      title: "Claim a task",
      description: "Claim an ASSIGNED external-worker task to work on it (→ IN_PROGRESS). Idempotent for this key; returns a 409 conflict if another runner already holds it (skip it and poll again).",
      inputSchema: { taskId: s("the task id") },
      handler: async (a) => ok(await cw.tasks.claim(a.taskId as string)),
    },
    {
      name: "task_progress",
      title: "Post task progress",
      description: "Post a visible progress note on a claimed task (e.g. 'picked up', 'opened PR #12'). state=\"blocked\" moves it to BLOCKED (needs a human); state=\"working\" resumes a blocked task. Refreshes the claim so it isn't auto-returned.",
      inputSchema: { taskId: s("the task id"), note: s("the progress note"), state: z.enum(["working", "blocked"]).optional() },
      handler: async (a) => ok(await cw.tasks.progress(a.taskId as string, { note: a.note as string, state: a.state as "working" | "blocked" | undefined })),
    },
    {
      name: "deliverable_submit",
      title: "Submit a deliverable",
      description: "Submit the result for a claimed task (→ IN_REVIEW for the org to approve). content is markdown/text/json; links are optional clickable references (e.g. a PR URL).",
      inputSchema: {
        taskId: s("the task id"),
        title: s("deliverable title"),
        content: s("the full deliverable content (markdown by default)"),
        summary: s("1-2 sentence summary"),
        confidence: z.number().min(0).max(1).optional(),
        format: z.enum(["markdown", "text", "json"]).optional(),
        links: z.array(z.object({ label: z.string(), url: z.string().url() })).max(20).optional().describe("clickable links, e.g. [{label:'View PR', url}]"),
      },
      handler: async (a) => ok(await cw.tasks.submitDeliverable(a.taskId as string, {
        title: a.title as string,
        content: a.content as string,
        summary: a.summary as string,
        confidence: a.confidence as number | undefined,
        format: a.format as "markdown" | "text" | "json" | undefined,
        links: a.links as { label: string; url: string }[] | undefined,
      })),
    },
    {
      name: "chat_pending",
      title: "List chats awaiting my reply",
      description: "For external-executor workers: dashboard chat messages a user sent that are waiting for me (the runner) to answer. Each turn includes recent conversation context and its sessionId. Poll this, then reply with chat_reply.",
      inputSchema: { workerId: z.string().optional(), limit: z.number().int().min(1).max(100).optional() },
      handler: async (a) => ok(await cw.chat.pending({ workerId: a.workerId as string | undefined, limit: a.limit as number | undefined })),
    },
    {
      name: "chat_history",
      title: "Get chat session messages",
      description: "Full message history for a chat session (build context before replying).",
      inputSchema: { sessionId: s("the chat session id") },
      handler: async (a) => ok(await cw.chat.messages(a.sessionId as string)),
    },
    {
      name: "chat_reply",
      title: "Reply to a chat",
      description: "Post my reply to a chat session for an external worker. The user sees it in the CreateWorker dashboard chat, as if the worker answered.",
      inputSchema: { sessionId: s("the chat session id"), content: s("the reply text (markdown ok)") },
      handler: async (a) => ok(await cw.chat.reply(a.sessionId as string, { content: a.content as string })),
    },
    {
      name: "approval_decide",
      title: "Approve / reject a task",
      description: "Decide a PROPOSED task's action: APPROVE (execute), REJECT, or EDIT (provide editedAction).",
      inputSchema: { taskId: s("the task id"), decision: z.enum(["APPROVE", "REJECT", "EDIT"]), editedAction: z.record(z.string(), z.unknown()).optional() },
      handler: async (a) => ok(await cw.approvals.create(a.taskId as string, { decision: a.decision as "APPROVE" | "REJECT" | "EDIT", editedAction: a.editedAction as Record<string, unknown> })),
    },
    {
      name: "clarification_answer",
      title: "Answer a clarification",
      description: "Answer a worker's clarifying question (CLARIFICATION_PENDING) by selecting an option.",
      inputSchema: { taskId: s("the task id"), proposalId: s("the proposal id from the task"), selectedOptionKey: s("the chosen option key"), note: z.string().optional() },
      handler: async (a) => ok(await cw.clarifications.answer(a.taskId as string, { proposalId: a.proposalId as string, selectedOptionKey: a.selectedOptionKey as string, note: a.note as string })),
    },
    {
      name: "deliverable_get",
      title: "Get deliverable",
      description: "Get a single deliverable by id, including its full content.",
      inputSchema: { deliverableId: s("the deliverable id") },
      handler: async (a) => ok(await cw.deliverables.get(a.deliverableId as string)),
    },
    {
      name: "knowledge_list",
      title: "List knowledge docs",
      description: "List the org's knowledge documents (paginated).",
      inputSchema: { cursor: z.string().optional(), limit: z.number().int().min(1).max(100).optional() },
      handler: async (a) => ok(await cw.knowledge.list({ cursor: a.cursor as string, limit: a.limit as number })),
    },
    {
      name: "knowledge_get",
      title: "Get knowledge doc",
      description: "Get a knowledge document by id.",
      inputSchema: { docId: s("the document id") },
      handler: async (a) => ok(await cw.knowledge.get(a.docId as string)),
    },
    {
      name: "knowledge_create",
      title: "Create knowledge doc",
      description: "Create a text knowledge document (chunked/embedded asynchronously). Use this to give workers reference material — e.g. your API docs.",
      inputSchema: { title: s("document title"), content: s("the document text"), categoryId: z.string().optional() },
      handler: async (a) => ok(await cw.knowledge.create({ title: a.title as string, content: a.content as string, categoryId: a.categoryId as string })),
    },
    {
      name: "knowledge_delete",
      title: "Delete knowledge doc",
      description: "Delete a knowledge document by id.",
      inputSchema: { docId: s("the document id") },
      handler: async (a) => ok(await cw.knowledge.delete(a.docId as string)),
    },
    {
      name: "connections_list",
      title: "List integration connections",
      description: "List integration connections (generic API + webhook).",
      inputSchema: { cursor: z.string().optional(), limit: z.number().int().min(1).max(100).optional() },
      handler: async (a) => ok(await cw.integrations.connections({ cursor: a.cursor as string, limit: a.limit as number })),
    },
    {
      name: "connection_create_api",
      title: "Connect an external API",
      description: "Create a generic_api connection so a bound worker can call YOUR app's API (outbound). allowedHosts is the required SSRF allowlist (e.g. ['api.example.com']).",
      inputSchema: {
        displayName: s("a label"),
        baseUrl: z.string().url().optional(),
        allowedHosts: z.array(z.string()).min(1).describe("hostnames the worker may call; supports *.example.com"),
        authMode: z.enum(["none", "bearer", "apiKey", "basic", "customHeaders"]).optional(),
        bearerToken: z.string().optional(),
        apiKey: z.string().optional(),
        apiKeyHeaderName: z.string().optional(),
        basicUsername: z.string().optional(),
        basicPassword: z.string().optional(),
      },
      handler: async (a) => ok(await cw.integrations.createApiConnection({
        displayName: a.displayName as string,
        baseUrl: a.baseUrl as string,
        allowedHosts: a.allowedHosts as string[],
        authMode: a.authMode as never,
        bearerToken: a.bearerToken as string,
        apiKey: a.apiKey as string,
        apiKeyHeaderName: a.apiKeyHeaderName as string,
        basicUsername: a.basicUsername as string,
        basicPassword: a.basicPassword as string,
      })),
    },
    {
      name: "connection_create_webhook",
      title: "Create an inbound webhook",
      description: "Create a webhook connection: returns an endpointUrl + signingSecret (once) your app POSTs events to, which become tasks for the bound worker.",
      inputSchema: { displayName: s("a label"), inboundAuthMode: z.enum(["signature", "apiKey", "none"]).optional(), generateSecret: z.boolean().optional() },
      handler: async (a) => ok(await cw.integrations.createWebhookConnection({ displayName: a.displayName as string, inbound: { authMode: (a.inboundAuthMode as never) ?? "signature", generateSecret: (a.generateSecret as boolean) ?? true } })),
    },
    {
      name: "connection_delete",
      title: "Disconnect a connection",
      description: "Disconnect an integration connection by id.",
      inputSchema: { connectionId: s("the connection id") },
      handler: async (a) => ok(await cw.integrations.deleteConnection(a.connectionId as string)),
    },
    {
      name: "bindings_list",
      title: "List worker bindings",
      description: "List worker↔connection bindings, optionally for one worker.",
      inputSchema: { workerId: z.string().optional() },
      handler: async (a) => ok(await cw.integrations.bindings({ workerId: a.workerId as string })),
    },
    {
      name: "binding_create",
      title: "Bind a connection to a worker",
      description: "Bind a connection to a worker so the worker can use it. purpose: OUTBOUND (worker calls your API), INBOUND (your app triggers the worker), or BOTH.",
      inputSchema: { workerId: s("the worker id"), connectionId: s("the connection id"), purpose: z.enum(["INBOUND", "OUTBOUND", "BOTH"]).optional() },
      handler: async (a) => ok(await cw.integrations.bind({ workerId: a.workerId as string, connectionId: a.connectionId as string, purpose: a.purpose as "INBOUND" | "OUTBOUND" | "BOTH" })),
    },
    {
      name: "binding_delete",
      title: "Unbind",
      description: "Remove a worker↔connection binding by id.",
      inputSchema: { bindingId: s("the binding id") },
      handler: async (a) => ok(await cw.integrations.unbind(a.bindingId as string)),
    },
    {
      name: "webhook_register",
      title: "Register an event webhook",
      description: "Subscribe a URL to CreateWorker events (task.completed, proposal.needs_approval, …). Returns a signing secret (once).",
      inputSchema: { url: z.string().url(), events: z.array(z.string()).min(1), description: z.string().optional() },
      handler: async (a) => ok(await cw.webhooks.register({ url: a.url as string, events: a.events as never, description: a.description as string })),
    },
  ];
}
