import { addAgent, errorResponse, removeAgent, setContextWindow } from "@/lib/hub";
import { readBody } from "@/lib/http";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function POST(req: Request, { params }: Ctx) {
  try {
    const { id } = await params;
    const body = await readBody(req);
    const agent = await addAgent(id, body);
    return Response.json({ agent }, { status: 201 });
  } catch (e) {
    return errorResponse(e);
  }
}

/** DELETE /api/rooms/:id/agents?agent=:agentId */
export async function DELETE(req: Request, { params }: Ctx) {
  try {
    const { id } = await params;
    const agentId = new URL(req.url).searchParams.get("agent") ?? "";
    await removeAgent(id, agentId);
    return Response.json({ ok: true });
  } catch (e) {
    return errorResponse(e);
  }
}

/** PATCH /api/rooms/:id/agents?agent=:agentId — set the context window to measure against. */
export async function PATCH(req: Request, { params }: Ctx) {
  try {
    const { id } = await params;
    const agentId = new URL(req.url).searchParams.get("agent") ?? "";
    const body = await readBody(req);
    return Response.json({ agent: await setContextWindow(id, agentId, body.contextWindow) });
  } catch (e) {
    return errorResponse(e);
  }
}
