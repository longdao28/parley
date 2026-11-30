import { continueRoom, errorResponse, getSnapshot, stopRoom, updateRoom } from "@/lib/hub";
import { readBody } from "@/lib/http";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: Request, { params }: Ctx) {
  try {
    const { id } = await params;
    const snapshot = await getSnapshot(id);
    if (!snapshot) return Response.json({ error: "Room not found." }, { status: 404 });
    return Response.json(snapshot);
  } catch (e) {
    return errorResponse(e);
  }
}

export async function PATCH(req: Request, { params }: Ctx) {
  try {
    const { id } = await params;
    const body = await readBody(req);
    return Response.json({ room: await updateRoom(id, body) });
  } catch (e) {
    return errorResponse(e);
  }
}

/** Room controls: { action: "stop" | "continue" } */
export async function POST(req: Request, { params }: Ctx) {
  try {
    const { id } = await params;
    const body = await readBody(req);
    if (body.action === "stop") await stopRoom(id);
    else if (body.action === "continue") await continueRoom(id);
    else return Response.json({ error: "Unknown action." }, { status: 400 });
    return Response.json({ ok: true });
  } catch (e) {
    return errorResponse(e);
  }
}
