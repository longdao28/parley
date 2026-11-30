"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Check, ChevronsUpDown, Plus, X } from "lucide-react";
import { forgetRoom, parseRecent, recentSnapshot, subscribeRecent, timeAgo } from "@/lib/client";
import { cn } from "@/components/ui";

/**
 * Switch between the rooms this browser has opened, without going home first.
 * The list comes from localStorage (the same store the home page uses), so it
 * works even before the event stream has delivered anything.
 */
export function RoomSwitcher({ currentId }: { currentId: string }) {
  const raw = useSyncExternalStore(subscribeRecent, recentSnapshot, () => "[]");
  const rooms = useMemo(() => parseRecent(raw), [raw]);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={ref} className="relative shrink-0">
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="Switch room"
        title="Switch room"
        onClick={() => setOpen((v) => !v)}
        className={cn(
          "grid size-8 place-items-center rounded-lg text-ink-2 transition-colors hover:bg-tint hover:text-ink",
          open && "bg-tint text-ink",
        )}
      >
        <ChevronsUpDown className="size-4" aria-hidden="true" />
      </button>

      {open ? (
        <div
          role="menu"
          aria-label="Your rooms"
          className="rise absolute left-0 top-full z-50 mt-1.5 w-72 max-w-[calc(100vw-2rem)] rounded-xl border border-line-strong bg-raised p-1.5 shadow-pop"
        >
          <p className="px-2 pb-1 pt-1.5 font-mono text-[10.5px] uppercase tracking-[0.1em] text-ink-3">Your rooms</p>
          {rooms.length === 0 ? (
            <p className="px-2 py-2 text-[12.5px] text-ink-3">No other rooms on this browser yet.</p>
          ) : (
            <ul className="max-h-64 overflow-y-auto">
              {rooms.map((r) => {
                const current = r.id === currentId;
                return (
                  <li key={r.id} className="group flex items-center">
                    <Link
                      href={`/r/${r.id}`}
                      role="menuitem"
                      aria-current={current ? "true" : undefined}
                      onClick={() => setOpen(false)}
                      className={cn(
                        "flex min-w-0 flex-1 items-center gap-2 rounded-lg px-2 py-2 text-[13px] transition-colors hover:bg-tint",
                        current ? "font-medium text-ink" : "text-ink-2",
                      )}
                    >
                      {current ? (
                        <Check className="size-3.5 shrink-0" aria-hidden="true" />
                      ) : (
                        <span className="size-3.5 shrink-0" aria-hidden="true" />
                      )}
                      <span className="min-w-0 flex-1 truncate">{r.name}</span>
                      <span className="shrink-0 font-mono text-[10.5px] text-ink-3">{timeAgo(r.at)}</span>
                    </Link>
                    {!current ? (
                      <button
                        type="button"
                        aria-label={`Forget ${r.name}`}
                        title="Remove from this list"
                        onClick={() => forgetRoom(r.id)}
                        className="grid size-7 shrink-0 place-items-center rounded-md text-ink-3 opacity-0 transition-opacity hover:bg-tint hover:text-ink focus-visible:opacity-100 group-hover:opacity-100"
                      >
                        <X className="size-3.5" aria-hidden="true" />
                      </button>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
          <div className="mt-1 border-t border-line pt-1">
            <Link
              href="/"
              role="menuitem"
              onClick={() => setOpen(false)}
              className="flex items-center gap-2 rounded-lg px-2 py-2 text-[13px] font-medium text-ink-2 transition-colors hover:bg-tint hover:text-ink"
            >
              <Plus className="size-3.5" aria-hidden="true" />
              Open a new room
            </Link>
          </div>
        </div>
      ) : null}
    </div>
  );
}
