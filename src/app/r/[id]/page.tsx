import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Room } from "@/components/room/room";
import { getRoom, getSnapshot } from "@/lib/hub";
import { normalizeShareOrigin } from "@/lib/origin";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ id: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params;
  const room = await getRoom(id);
  return { title: room ? `${room.name} · Parley` : "Parley", robots: { index: false } };
}

export default async function RoomPage({ params }: Props) {
  const { id } = await params;
  const room = await getRoom(id);
  if (!room) notFound();
  // Seed the first screen here so the transcript does not wait on the event stream.
  const initial = await getSnapshot(room.id, 30);
  // A deployment-wide address for a host who browses at localhost. Read here so it
  // stays a server setting and is not baked into the client bundle.
  const fallbackOrigin =
    normalizeShareOrigin(process.env.PARLEY_PUBLIC_URL ?? process.env.PUBLIC_URL ?? "") ?? null;
  return (
    <Room
      id={room.id}
      initialName={room.name}
      initial={initial}
      fallbackOrigin={fallbackOrigin}
    />
  );
}
