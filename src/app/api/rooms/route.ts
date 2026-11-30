import { createRoom, errorResponse } from "@/lib/hub";
import { readBody } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const body = await readBody(req);
    const room = await createRoom({ name: body.name, brief: body.brief });
    return Response.json({ room }, { status: 201 });
  } catch (e) {
    return errorResponse(e);
  }
}
