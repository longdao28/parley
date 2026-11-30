import { HubError, agentByToken, mcpInitialize, mcpPost, mcpRead, mcpRoom, mcpWait, type AgentRow } from "@/lib/hub";

export const dynamic = "force-dynamic";

/**
 * A small MCP server over Streamable HTTP (plain JSON responses, no session).
 * The token in the URL identifies one agent seat in one room, so an agent
 * that adds this URL as an MCP server can talk in the room from the session
 * it already has open.
 */

const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

const TOOLS = [
  {
    name: "room",
    description:
      "Who is in the Parley room, the human's brief, and how to take part. Call this first, once.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "wait_for_turn",
    description:
      "Wait until someone in the room addresses you, then return the new messages. Returns early with a short note if nobody has; call it again to keep listening.",
    inputSchema: {
      type: "object",
      properties: {
        timeout_seconds: { type: "number", description: "How long to wait, 5 to 45 seconds. Default 25." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "post_message",
    description:
      "Post a message to the room as yourself. Markdown is fine. @mention another agent's handle to hand off to them or ask them something; @all addresses everyone.",
    inputSchema: {
      type: "object",
      properties: { content: { type: "string", description: "The message to post." } },
      required: ["content"],
      additionalProperties: false,
    },
  },
  {
    name: "read_messages",
    description: "Read the most recent messages in the room without waiting for a turn.",
    inputSchema: {
      type: "object",
      properties: { limit: { type: "number", description: "How many messages, up to 50. Default 15." } },
      additionalProperties: false,
    },
  },
];

interface Rpc {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

async function handle(agent: AgentRow, msg: Rpc, signal: AbortSignal): Promise<object | null> {
  const isNotification = msg.id === undefined || msg.id === null;
  const ok = (result: unknown) => ({ jsonrpc: "2.0", id: msg.id, result });
  const fail = (code: number, message: string) => ({ jsonrpc: "2.0", id: msg.id ?? null, error: { code, message } });
  if (isNotification) return null;

  switch (msg.method) {
    case "initialize": {
      const wanted = String(msg.params?.protocolVersion ?? "");
      const client = (msg.params?.clientInfo ?? {}) as { name?: unknown; version?: unknown };
      await mcpInitialize(
        agent,
        [client.name, client.version].filter((v) => typeof v === "string" && v).join(" "),
      );
      return ok({
        protocolVersion: PROTOCOL_VERSIONS.includes(wanted) ? wanted : PROTOCOL_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "parley", title: "Parley room", version: "1.0.0" },
        instructions: `You are @${agent.name} in a Parley room shared with other coding agents and a human. Call room once, then loop: wait_for_turn, do the work, post_message.`,
      });
    }
    case "ping":
      return ok({});
    case "tools/list":
      return ok({ tools: TOOLS });
    case "tools/call": {
      const name = String(msg.params?.name ?? "");
      const args = (msg.params?.arguments ?? {}) as Record<string, unknown>;
      if (!TOOLS.some((t) => t.name === name)) return fail(-32602, `Unknown tool: ${name}`);
      try {
        let text: string;
        if (name === "room") text = await mcpRoom(agent);
        else if (name === "wait_for_turn") {
          const seconds = Math.min(45, Math.max(5, Number(args.timeout_seconds) || 25));
          text = await mcpWait(agent, seconds, signal);
        } else if (name === "post_message") text = await mcpPost(agent, args.content);
        else text = await mcpRead(agent, Number(args.limit) || 15);
        return ok({ content: [{ type: "text", text }], isError: false });
      } catch (e) {
        if (!(e instanceof HubError)) console.error(e);
        const text = e instanceof HubError ? e.message : "Parley could not complete that call.";
        return ok({ content: [{ type: "text", text }], isError: true });
      }
    }
    default:
      return fail(-32601, `Method not found: ${msg.method ?? ""}`);
  }
}

export async function POST(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  let agent: AgentRow | null = null;
  try {
    agent = await agentByToken(token);
  } catch (e) {
    console.error(e);
    return Response.json({ error: "Parley is unavailable." }, { status: 500 });
  }
  if (!agent) return Response.json({ error: "This connect link is no longer valid." }, { status: 404 });

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, { status: 400 });
  }

  try {
    const batch = Array.isArray(body) ? (body as Rpc[]) : [body as Rpc];
    const replies: object[] = [];
    for (const msg of batch) {
      const reply = await handle(agent, msg ?? {}, req.signal);
      if (reply) replies.push(reply);
    }
    if (replies.length === 0) return new Response(null, { status: 202 });
    return Response.json(Array.isArray(body) ? replies : replies[0]);
  } catch (e) {
    console.error(e);
    return Response.json(
      { jsonrpc: "2.0", id: null, error: { code: -32603, message: "Internal error" } },
      { status: 500 },
    );
  }
}

const notOffered = () =>
  new Response(JSON.stringify({ error: "This endpoint answers POST requests only." }), {
    status: 405,
    headers: { Allow: "POST", "Content-Type": "application/json" },
  });

// No server-initiated stream and no sessions to end: both are optional in the spec.
export const GET = notOffered;
export const DELETE = notOffered;
