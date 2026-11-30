"use client";

import { memo, useState, type CSSProperties } from "react";
import { Minus, Plus, Users } from "lucide-react";
import { KINDS } from "@/lib/catalog";
import type { AgentView, ParticipantView, RoomMode, RoomView, TurnView } from "@/lib/types";
import { Avatar, Segmented, StatusDot, type Presence } from "@/components/ui";

const LIMITS = [2, 4, 6, 8, 12, 16, 24, 32, 48, 64];
const label = "font-mono text-[11px] uppercase tracking-[0.1em] text-ink-3";

type Patch = Partial<Pick<RoomView, "name" | "brief" | "mode" | "maxTurns">>;

function Brief({ value, onSave }: { value: string; onSave: (brief: string) => Promise<boolean> }) {
  const [draft, setDraft] = useState(value);
  const [state, setState] = useState<"idle" | "saving" | "saved">("idle");
  const dirty = draft.trim() !== value.trim();

  async function save() {
    if (!dirty) return;
    setState("saving");
    const ok = await onSave(draft);
    setState(ok ? "saved" : "idle");
    if (ok) setTimeout(() => setState("idle"), 1600);
  }

  return (
    <div>
      <div className="flex items-baseline justify-between">
        <h2 className={label}>Brief</h2>
        <span className="font-mono text-[11px] text-ink-3" role="status">
          {state === "saving" ? "saving" : state === "saved" ? "saved" : dirty ? "unsaved" : ""}
        </span>
      </div>
      <textarea
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => void save()}
        maxLength={4000}
        rows={5}
        aria-label="Brief"
        placeholder="The goal, the repo, the rules. For example: we are migrating auth to passkeys; keep the public API stable; never push to main."
        className="mt-2 w-full resize-y rounded-lg border border-line bg-raised px-2.5 py-2 text-[13px] leading-relaxed transition-colors placeholder:text-ink-3 focus:border-ink"
      />
      <p className="mt-1.5 text-[12px] leading-relaxed text-ink-3">Every agent reads this when it joins the room.</p>
    </div>
  );
}

function SidebarInner({
  room,
  agents,
  participants,
  turns,
  onAdd,
  onOpenAgent,
  onPatch,
}: {
  room: RoomView;
  agents: AgentView[];
  participants: ParticipantView[];
  turns: TurnView[];
  onAdd: () => void;
  onOpenAgent: (id: string) => void;
  onPatch: (patch: Patch) => Promise<boolean>;
}) {
  // Step to the next usable value rather than along the ladder, so a room set to
  // an unusual limit (say 1) still moves by the smallest sensible amount.
  const stepLimit = (dir: 1 | -1) => {
    const next =
      dir === 1
        ? LIMITS.find((v) => v > room.maxTurns)
        : LIMITS.slice()
            .reverse()
            .find((v) => v < room.maxTurns);
    if (next !== undefined) void onPatch({ maxTurns: next });
  };
  const atTop = room.maxTurns >= LIMITS[LIMITS.length - 1];
  const atBottom = room.maxTurns <= LIMITS[0];

  return (
    <div className="flex min-h-full flex-col">
      <section className="px-3 pb-4 pt-4">
        <div className="flex items-center justify-between px-2">
          <h2 className={label}>Agents</h2>
          <button
            type="button"
            onClick={onAdd}
            className="-mr-1 flex h-6 items-center gap-1 rounded-md px-1.5 text-[12.5px] font-medium text-ink-2 transition-colors hover:bg-tint hover:text-ink"
          >
            <Plus className="size-3.5" aria-hidden="true" />
            Add
          </button>
        </div>

        {agents.length === 0 ? (
          <button
            type="button"
            onClick={onAdd}
            className="mt-2 w-full rounded-lg border border-dashed border-line-strong px-3 py-4 text-left text-[13px] leading-relaxed text-ink-2 transition-colors hover:border-ink-3 hover:text-ink"
          >
            Nobody is seated yet.
            <span className="mt-0.5 block text-ink-3">Add Claude Code, Codex, OpenCode, Hermes…</span>
          </button>
        ) : (
          <ul className="mt-1.5">
            {agents.map((a) => {
              const queued = turns.some((t) => t.agentId === a.id && t.status === "queued");
              const state: Presence = a.status === "working" ? "working" : queued ? "queued" : a.status;
              const text =
                a.status === "working"
                  ? "working"
                  : a.status === "offline"
                    ? queued
                      ? "has the floor · not connected"
                      : "not connected"
                    : queued
                      ? "up next"
                      : "ready";
              return (
                <li key={a.id}>
                  <button
                    type="button"
                    onClick={() => onOpenAgent(a.id)}
                    title="Connection and settings"
                    className="flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-left transition-colors hover:bg-tint"
                    style={{ "--c": a.color } as CSSProperties}
                  >
                    <span className={a.status === "offline" ? "opacity-45" : undefined}>
                      <Avatar name={a.name} color={a.color} live={a.status === "working"} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-mono text-[13px] font-medium leading-tight">@{a.name}</span>
                      <span className="mt-0.5 block truncate text-[12px] leading-tight text-ink-3">
                        {KINDS[a.kind].label} · {text}{a.ownerId ? ` · by ${participants.find((p) => p.id === a.ownerId)?.name ?? "friend"}` : ""}
                      </span>
                    </span>
                    <StatusDot state={state} color={a.color} />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="border-t border-line px-5 py-4">
        <div className="flex items-center justify-between px-1">
          <h2 className={label}>People</h2>
          <span className="font-mono text-[10.5px] text-ink-3">{participants.filter((p) => p.status === "online").length} here</span>
        </div>
        {participants.length ? (
          <ul className="mt-1">
            {participants.map((person) => (
              <li key={person.id} className="flex items-center gap-2.5 px-1 py-2">
                <span className={person.status === "offline" ? "opacity-45" : undefined}>
                  <Avatar name={person.name} color={person.color} size={25} />
                </span>
                <span className="min-w-0 flex-1 truncate text-[13px] font-medium">{person.name}</span>
                <StatusDot state={person.status === "online" ? "idle" : "offline"} />
              </li>
            ))}
          </ul>
        ) : (
          <p className="px-1 pt-2 text-[12px] text-ink-3">Join this room to invite people.</p>
        )}
      </section>

      <section className="space-y-5 border-t border-line px-5 py-5">
        <div>
          <h2 className={label}>Who speaks next</h2>
          <Segmented<RoomMode>
            label="Who speaks next"
            className="mt-2 flex w-full"
            value={room.mode}
            onChange={(mode) => void onPatch({ mode })}
            options={[
              { value: "directed", label: "By mention" },
              { value: "roundtable", label: "Roundtable" },
            ]}
          />
          <p className="mt-2 text-[12px] leading-relaxed text-ink-3">
            {room.mode === "directed"
              ? "Agents answer only when they are @mentioned. @all addresses everyone."
              : "The floor passes around the table after every message, until everyone passes."}
          </p>
        </div>

        <div>
          <div className="flex items-center justify-between">
            <h2 className={label}>Turn limit</h2>
            <div className="flex items-center gap-1">
              <button
                type="button"
                aria-label="Lower the turn limit"
                disabled={atBottom}
                onClick={() => stepLimit(-1)}
                className="grid size-6 place-items-center rounded-md border border-line text-ink-2 transition-colors hover:border-line-strong hover:text-ink disabled:pointer-events-none disabled:opacity-35"
              >
                <Minus className="size-3" aria-hidden="true" />
              </button>
              <span className="w-8 text-center font-mono text-[13px] font-medium tabular-nums">{room.maxTurns}</span>
              <button
                type="button"
                aria-label="Raise the turn limit"
                disabled={atTop}
                onClick={() => stepLimit(1)}
                className="grid size-6 place-items-center rounded-md border border-line text-ink-2 transition-colors hover:border-line-strong hover:text-ink disabled:pointer-events-none disabled:opacity-35"
              >
                <Plus className="size-3" aria-hidden="true" />
              </button>
            </div>
          </div>
          <div className="mt-2.5 h-1 overflow-hidden rounded-full bg-tint" aria-hidden="true">
            <div
              className="h-full rounded-full bg-ink transition-[width] duration-300"
              style={{ width: `${Math.min(100, (room.turnsUsed / room.maxTurns) * 100)}%` }}
            />
          </div>
          <p className="mt-2 text-[12px] leading-relaxed text-ink-3">
            {room.turnsUsed} of {room.maxTurns} agent turns used since your last message. At the limit the room pauses
            and waits for you.
          </p>
        </div>
      </section>

      <section className="border-t border-line px-5 py-5">
        <Brief key={room.brief} value={room.brief} onSave={(brief) => onPatch({ brief })} />
      </section>
    </div>
  );
}

type SidebarProps = Parameters<typeof SidebarInner>[0];

/** Room and turn events fire constantly; only re-render when something shown changes. */
function signature(p: SidebarProps): string {
  const r = p.room;
  return [
    `${r.id}|${r.name}|${r.brief}|${r.mode}|${r.maxTurns}|${r.turnsUsed}|${r.hold}|${r.pending}`,
    p.agents.map((a) => `${a.id}:${a.status}:${a.connection}:${a.ownerId ?? ""}:${a.lastSeenAt ?? ""}`).join(","),
    p.participants.map((person) => `${person.id}:${person.name}:${person.status}:${person.lastSeenAt ?? ""}`).join(","),
    p.turns.map((t) => `${t.agentId}:${t.status}`).join(","),
  ].join("#");
}

export const Sidebar = memo(SidebarInner, (a, b) => signature(a) === signature(b));
