import {
  agentByToken,
  bridgeBye,
  bridgeEvents,
  bridgeHello,
  bridgeWhoami,
  errorResponse,
  waitForTurn,
} from "@/lib/hub";
import { readBody } from "@/lib/http";
import type { BridgeEvent } from "@/lib/types";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ token: string }> };

const gone = () => Response.json({ error: "This connect link is no longer valid." }, { status: 404 });

/**
 * Long-poll used by parley.cjs: holds the request open until this agent is
 * given the floor (200 + the turn) or the wait runs out (204).
 */
export async function GET(req: Request, { params }: Ctx) {
  try {
    const { token } = await params;
    const agent = await agentByToken(token);
    if (!agent) return gone();
    const query = new URL(req.url).searchParams;
    const wait = Math.min(25, Math.max(0, Number(query.get("wait") ?? 20) || 0));
    const turn = await waitForTurn(agent, wait * 1000, req.signal, "bridge", query.get("conn") ?? undefined);
    if (!turn) return new Response(null, { status: 204 });
    return Response.json(turn);
  } catch (e) {
    return errorResponse(e);
  }
}

/** { op: "whoami" | "hello" | "events" | "bye", ... } */
export async function POST(req: Request, { params }: Ctx) {
  try {
    const { token } = await params;
    const agent = await agentByToken(token);
    if (!agent) return gone();
    const body = await readBody(req);
    const conn = typeof body.conn === "string" && body.conn.length <= 40 ? body.conn : undefined;
    switch (body.op) {
      case "whoami":
        return Response.json(await bridgeWhoami(agent));
      case "hello":
        return Response.json(await bridgeHello(agent, body.info));
      case "events":
        return Response.json(
          await bridgeEvents(
            agent,
            String(body.turnId ?? ""),
            Array.isArray(body.events) ? (body.events as BridgeEvent[]) : [],
            conn,
          ),
        );
      case "bye":
        return Response.json(await bridgeBye(agent, conn));
      default:
        return Response.json({ error: "Unknown op." }, { status: 400 });
    }
  } catch (e) {
    return errorResponse(e);
  }
}
