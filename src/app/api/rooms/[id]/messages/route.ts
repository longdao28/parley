import { errorResponse, olderMessages, postHumanMessage } from "@/lib/hub";
import { readBody } from "@/lib/http";

export const dynamic = "force-dynamic";

/** GET /api/rooms/:id/messages?before=<messageId>&limit=<n> — older history. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const query = new URL(req.url).searchParams;
    const before = Number(query.get("before") ?? 0);
    if (!Number.isFinite(before) || before <= 0) {
      return Response.json({ error: "A numeric `before` message id is required." }, { status: 400 });
    }
    return Response.json(await olderMessages(id, before, Number(query.get("limit") ?? 60)));
  } catch (e) {
    return errorResponse(e);
  }
}

/** POST /api/rooms/:id/messages — a message from the human. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const body = await readBody(req);
    const message = await postHumanMessage(id, body.content, body.participantToken);
    return Response.json({ message }, { status: 201 });
  } catch (e) {
    return errorResponse(e);
  }
}
