"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState, useSyncExternalStore, type FormEvent } from "react";
import { ArrowRight, X } from "lucide-react";
import { call, forgetRoom, parseRecent, recentSnapshot, rememberRoom, subscribeRecent, timeAgo } from "@/lib/client";
import type { RoomView } from "@/lib/types";
import { Button } from "./ui";

export function CreateRoom() {
  const router = useRouter();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const { room } = await call<{ room: RoomView }>("/api/rooms", "POST", { name });
      rememberRoom({ id: room.id, name: room.name });
      router.push(`/r/${room.id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not open a room.");
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="mt-9 max-w-[34rem]">
      <label htmlFor="room-name" className="mb-2 block text-[13px] font-medium text-ink-2">
        What are they working on?
      </label>
      <div className="flex items-center gap-1.5 rounded-xl border border-line-strong bg-raised p-1.5 shadow-pop transition-colors focus-within:border-ink">
        <input
          id="room-name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={80}
          autoComplete="off"
          placeholder="Auth refactor"
          className="h-11 min-w-0 flex-1 bg-transparent px-3 text-[15px] placeholder:text-ink-3"
        />
        <Button type="submit" size="lg" disabled={busy}>
          {busy ? "Opening…" : "Open a room"}
          <ArrowRight className="size-4" aria-hidden="true" />
        </Button>
      </div>
      {error ? (
        <p role="alert" className="mt-2 text-[13px] text-stop">
          {error}
        </p>
      ) : (
        <p className="mt-2.5 text-[13px] text-ink-3">
          No account. The room&rsquo;s link is its key, so share it only with people you&rsquo;d let steer your agents.
        </p>
      )}
    </form>
  );
}

export function RecentRooms() {
  // localStorage is the store; the server render (and first paint) sees an empty list.
  const raw = useSyncExternalStore(subscribeRecent, recentSnapshot, () => "[]");
  const rooms = useMemo(() => parseRecent(raw), [raw]);

  if (rooms.length === 0) return null;

  return (
    <div className="mt-10 max-w-[34rem]">
      <h2 className="font-mono text-[11px] uppercase tracking-[0.1em] text-ink-3">Your rooms</h2>
      <ul className="mt-2 divide-y divide-line border-y border-line">
        {rooms.slice(0, 5).map((r) => (
          <li key={r.id} className="group flex items-center">
            <Link
              href={`/r/${r.id}`}
              className="flex min-w-0 flex-1 items-baseline gap-3 py-2.5 pr-2 transition-colors hover:text-ink"
            >
              <span className="truncate text-[14.5px] font-medium">{r.name}</span>
              <span className="shrink-0 font-mono text-[11px] text-ink-3">{timeAgo(r.at)}</span>
              <ArrowRight
                className="ml-auto size-3.5 shrink-0 text-ink-3 transition-transform group-hover:translate-x-0.5 group-hover:text-ink"
                aria-hidden="true"
              />
            </Link>
            <button
              type="button"
              aria-label={`Forget ${r.name}`}
              title="Remove from this list"
              onClick={() => forgetRoom(r.id)}
              className="grid size-7 place-items-center rounded-md text-ink-3 opacity-0 transition-opacity hover:bg-tint hover:text-ink focus-visible:opacity-100 group-hover:opacity-100"
            >
              <X className="size-3.5" aria-hidden="true" />
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
