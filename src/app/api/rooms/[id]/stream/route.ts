import { bus } from "@/lib/bus";
import { ensureJanitor, getRoom, getSnapshot } from "@/lib/hub";
import type { RoomEvent } from "@/lib/types";

export const dynamic = "force-dynamic";

/**
 * One event object is handed to every viewer of a room. Serializing it once per
 * event instead of once per viewer keeps fan-out cheap when a room is busy.
 */
const frames = new WeakMap<object, string>();
function frame(event: RoomEvent): string {
  const cached = frames.get(event);
  if (cached !== undefined) return cached;
  const next = `data: ${JSON.stringify(event)}\n\n`;
  frames.set(event, next);
  return next;
}

/**
 * Server-sent events for one room. Every connection starts with a full
 * snapshot, so a reconnect is always enough to get back in sync.
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const room = await getRoom(id);
  if (!room) return Response.json({ error: "Room not found." }, { status: 404 });
  ensureJanitor();

  const encoder = new TextEncoder();
  let cleanup = () => {};

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      let heartbeat: ReturnType<typeof setInterval> | undefined;
      let unsubscribe = () => {};

      const close = () => {
        if (closed) return;
        closed = true;
        unsubscribe();
        if (heartbeat) clearInterval(heartbeat);
        try {
          controller.close();
        } catch {
          // already closed by the client
        }
      };
      cleanup = close;

      const write = (chunk: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          close();
        }
      };
      const send = (event: RoomEvent) => write(frame(event));

      // Subscribe first and hold events back until the snapshot is out,
      // so nothing that happens during the query is lost.
      const held: RoomEvent[] = [];
      let ready = false;
      unsubscribe = bus.subscribe(id, (event) => (ready ? send(event) : held.push(event)));
      req.signal.addEventListener("abort", close);

      write("retry: 1500\n\n");
      try {
        const snapshot = await getSnapshot(id);
        if (!snapshot) return close();
        send({ type: "snapshot", ...snapshot });
      } catch {
        return close();
      }
      for (const event of held) send(event);
      ready = true;

      heartbeat = setInterval(() => write(": keep-alive\n\n"), 15_000);
    },
    cancel() {
      cleanup();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
