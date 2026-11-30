import { errorResponse, roomUsage } from "@/lib/hub";

export const dynamic = "force-dynamic";

/** Token, cost and context-window usage for a room, aggregated per agent seat. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const usage = await roomUsage(id);
    if (!usage) return Response.json({ error: "Room not found." }, { status: 404 });
    return Response.json({ usage });
  } catch (e) {
    return errorResponse(e);
  }
}
