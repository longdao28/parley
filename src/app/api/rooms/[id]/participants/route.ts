import { errorResponse, joinParticipant } from "@/lib/hub";
import { readBody } from "@/lib/http";

export const dynamic = "force-dynamic";

/** Join via the room invite link, or refresh this browser's participant presence. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const body = await readBody(req);
    const participant = await joinParticipant(id, { name: body.name, token: body.token });
    return Response.json({ participant });
  } catch (e) {
    return errorResponse(e);
  }
}
