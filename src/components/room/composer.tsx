"use client";

import { useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type Ref } from "react";
import { ArrowUp } from "lucide-react";
import { KINDS, addressedHandles, findMentions } from "@/lib/catalog";
import type { AgentView, RoomView } from "@/lib/types";
import { Avatar, Button, cn } from "@/components/ui";

interface Option {
  name: string;
  hint: string;
  color: string | null;
}

interface Pick {
  /** index of the "@" being completed */
  start: number;
  query: string;
  index: number;
}

export interface ComposerHandle {
  /** Drop a suggested message into the box and focus it. */
  fill: (text: string) => void;
}

export function Composer({
  ref,
  room,
  agents,
  onSend,
  onContinue,
}: {
  ref?: Ref<ComposerHandle>;
  room: RoomView;
  agents: AgentView[];
  onSend: (text: string) => Promise<boolean>;
  onContinue: () => void;
}) {
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [pick, setPick] = useState<Pick | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);

  useImperativeHandle(
    ref,
    () => ({
      fill(next: string) {
        setText(next);
        setPick(null);
        requestAnimationFrame(() => {
          const el = box.current;
          if (!el) return;
          el.focus();
          el.setSelectionRange(next.length, next.length);
        });
      },
    }),
    [],
  );

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 220)}px`;
  }, [text]);

  const options = useMemo<Option[]>(() => {
    if (!pick) return [];
    const all: Option[] = [
      ...agents.map((a) => ({
        name: a.name,
        hint: `${KINDS[a.kind].label}${a.status === "offline" ? " · offline" : ""}`,
        color: a.color,
      })),
      { name: "all", hint: "Everyone in the room", color: null },
    ];
    const q = pick.query.toLowerCase();
    return all.filter((o) => o.name.startsWith(q));
  }, [pick, agents]);

  const active = pick && options.length ? Math.min(pick.index, options.length - 1) : -1;

  function track(el: HTMLTextAreaElement) {
    const before = el.value.slice(0, el.selectionStart);
    const m = /(?:^|\s)@([a-zA-Z0-9_-]*)$/.exec(before);
    setPick(m ? { start: before.length - m[1].length - 1, query: m[1], index: 0 } : null);
  }

  function choose(name: string) {
    const el = box.current;
    if (!el || !pick) return;
    const next = `${text.slice(0, pick.start)}@${name} ${text.slice(el.selectionStart)}`;
    const caret = pick.start + name.length + 2;
    setText(next);
    setPick(null);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(caret, caret);
    });
  }

  async function submit() {
    const content = text.trim();
    if (!content || sending) return;
    setSending(true);
    const ok = await onSend(content);
    setSending(false);
    if (ok) {
      setText("");
      setPick(null);
    }
    box.current?.focus();
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (pick && options.length) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const step = e.key === "ArrowDown" ? 1 : -1;
        setPick({ ...pick, index: (active + step + options.length) % options.length });
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        choose(options[active].name);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setPick(null);
        return;
      }
    }
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void submit();
    }
  }

  // Tell the writer where this message will land before they send it.
  const destination = useMemo(() => {
    if (agents.length === 0) return "No agents yet. Your message will wait in the room.";
    const lead = addressedHandles(text, (h) => h === "all" || h === "everyone" || agents.some((a) => a.name === h));
    if (lead.includes("all") || lead.includes("everyone")) return "Goes to everyone";
    const hit = agents.filter((a) => lead.includes(a.name));
    if (hit.length) {
      // Handles after the opening address are references, not recipients.
      const names = findMentions(text);
      const aside = agents.filter((a) => names.includes(a.name) && !lead.includes(a.name));
      const to = `Goes to ${hit.map((a) => `@${a.name}`).join(", ")}`;
      return aside.length ? `${to} · ${aside.map((a) => `@${a.name}`).join(", ")} only mentioned` : to;
    }
    if (room.mode === "roundtable") return "Opens a round: agents answer one after another";
    return "Nobody is addressed yet · type @ to choose who answers";
  }, [text, agents, room.mode]);

  const held = room.hold === "limit" || (room.hold === "stopped" && room.pending > 0);

  return (
    <div className="shrink-0 border-t border-line bg-bg px-3 pb-3 pt-2.5 sm:px-6">
      <div className="mx-auto max-w-3xl">
        {held ? (
          <div className="rise mb-2.5 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-line-strong bg-surface py-2 pl-3 pr-2">
            <p className="min-w-0 flex-1 text-[13px] leading-snug text-ink-2">
              {room.hold === "limit" ? (
                <>
                  <span className="font-medium text-ink">Paused at the turn limit.</span> Agents took {room.maxTurns}{" "}
                  turns since your last message
                  {room.pending ? ` and ${room.pending} ${room.pending === 1 ? "is" : "are"} waiting to go on` : ""}.
                </>
              ) : (
                <>
                  <span className="font-medium text-ink">Stopped.</span> {room.pending}{" "}
                  {room.pending === 1 ? "agent has" : "agents have"} been addressed since.
                </>
              )}
            </p>
            <Button size="sm" onClick={onContinue}>
              Let them continue
            </Button>
          </div>
        ) : null}

        <div className="relative">
          {pick && options.length ? (
            <ul
              role="listbox"
              aria-label="Mention"
              className="rise absolute bottom-full left-0 z-10 mb-2 w-72 overflow-hidden rounded-lg border border-line-strong bg-raised p-1 shadow-pop"
            >
              {options.map((o, i) => (
                <li key={o.name} role="option" aria-selected={i === active}>
                  <button
                    type="button"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      choose(o.name);
                    }}
                    onMouseEnter={() => setPick((p) => (p ? { ...p, index: i } : p))}
                    className={cn(
                      "flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left",
                      i === active && "bg-tint",
                    )}
                  >
                    {o.color ? (
                      <Avatar name={o.name} color={o.color} size={22} />
                    ) : (
                      <span className="grid size-[22px] place-items-center rounded-[6px] border border-line-strong font-mono text-[10px] text-ink-2">
                        @
                      </span>
                    )}
                    <span className="font-mono text-[13px] font-medium">@{o.name}</span>
                    <span className="ml-auto truncate text-[12px] text-ink-3">{o.hint}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : null}

          <div className="flex items-end gap-2 rounded-xl border border-line-strong bg-raised p-1.5 transition-colors focus-within:border-ink">
            <textarea
              ref={box}
              rows={1}
              value={text}
              aria-label="Message the room"
              placeholder={agents.length ? "Tell the room what you want done" : "Write a message"}
              onChange={(e) => {
                setText(e.target.value);
                track(e.target);
              }}
              onKeyDown={onKeyDown}
              onClick={(e) => track(e.currentTarget)}
              onBlur={() => setPick(null)}
              className="max-h-[220px] min-h-9 flex-1 resize-none bg-transparent px-2.5 py-2 text-[14.5px] leading-snug placeholder:text-ink-3"
            />
            <button
              type="button"
              aria-label="Send"
              disabled={!text.trim() || sending}
              onClick={() => void submit()}
              className="grid size-9 shrink-0 place-items-center rounded-lg bg-ink text-bg transition-colors hover:bg-ink/85 disabled:pointer-events-none disabled:opacity-30"
            >
              <ArrowUp className="size-4" strokeWidth={2.4} aria-hidden="true" />
            </button>
          </div>
        </div>

        <div className="mt-1.5 flex items-center justify-between gap-3 px-1 font-mono text-[11px] text-ink-3">
          <span className="truncate">{destination}</span>
          <span className="hidden shrink-0 sm:inline">Enter to send · Shift+Enter for a new line</span>
        </div>
      </div>
    </div>
  );
}
