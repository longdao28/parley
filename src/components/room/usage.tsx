"use client";

import { useCallback, useEffect, useState, type CSSProperties } from "react";
import { BarChart3, X } from "lucide-react";
import type { AgentUsage, DayUsage, PersonUsage, RecentTurn, RoomUsage } from "@/lib/hub";
import { call } from "@/lib/client";
import { KINDS } from "@/lib/catalog";
import { formatTokens } from "@/lib/format";
import { Avatar, Button, Dialog, cn } from "@/components/ui";

export function formatCost(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "—";
  return n < 0.01 ? `$${n.toFixed(4)}` : `$${n.toFixed(2)}`;
}

export function formatDuration(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s <= 0) return "—";
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, "0")}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}

const label = "font-mono text-[10.5px] uppercase tracking-[0.1em] text-ink-3";
const shortDay = (day: string) => {
  const [, m, d] = day.split("-");
  return `${Number(m)}/${Number(d)}`;
};

function Stat({ title, value, sub }: { title: string; value: string; sub?: string }) {
  return (
    <div className="min-w-0">
      <p className={label}>{title}</p>
      <p className="mt-1 truncate font-mono text-[19px] font-semibold tabular-nums leading-none">{value}</p>
      {sub ? <p className="mt-1 truncate font-mono text-[11px] text-ink-3">{sub}</p> : null}
    </div>
  );
}

/** Spend per day for the last two weeks. Empty days are drawn, so gaps read as gaps. */
function DailyChart({ days }: { days: DayUsage[] }) {
  const peak = Math.max(0, ...days.map((d) => d.tokens));
  const total = days.reduce((acc, d) => acc + d.tokens, 0);
  return (
    <div>
      <div className="flex items-baseline justify-between">
        <p className={label}>Last 14 days</p>
        <span className="font-mono text-[11px] text-ink-3">{total > 0 ? `${formatTokens(total)} tokens` : "no spend yet"}</span>
      </div>
      <div className="mt-2 flex h-16 items-end gap-[3px]" role="img" aria-label="Tokens per day, last 14 days">
        {days.map((d) => {
          const h = peak > 0 ? Math.max(d.tokens > 0 ? 6 : 2, (d.tokens / peak) * 100) : 2;
          return (
            <div
              key={d.day}
              title={`${d.day}: ${formatTokens(d.tokens)} tokens · ${d.turns} turn${d.turns === 1 ? "" : "s"} · ${formatCost(d.costUsd)}`}
              className={cn("flex-1 rounded-[3px] transition-[height] duration-300", d.tokens > 0 ? "bg-ink" : "bg-tint")}
              style={{ height: `${h}%` }}
            />
          );
        })}
      </div>
      <div className="mt-1 flex justify-between font-mono text-[10px] text-ink-3">
        <span>{shortDay(days[0]?.day ?? "")}</span>
        <span>today</span>
      </div>
    </div>
  );
}

/** How full the model's context window got, with the window itself editable. */
function ContextBar({ row, onSave }: { row: AgentUsage; onSave: (value: number | null) => Promise<boolean> }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(String(row.contextWindow));
  const [busy, setBusy] = useState(false);

  const used = row.lastContext || row.peakContext;
  const pct = row.contextWindow > 0 ? Math.min(100, (used / row.contextWindow) * 100) : 0;
  const tone = pct >= 90 ? "bg-stop" : pct >= 70 ? "bg-warn" : "bg-ok";

  async function save() {
    setBusy(true);
    const trimmed = draft.trim();
    const ok = await onSave(trimmed === "" ? null : Number(trimmed.replace(/[,\s_]/g, "")));
    setBusy(false);
    if (ok) setEditing(false);
  }

  return (
    <div className="mt-2">
      <div className="flex items-baseline justify-between gap-2">
        <span className="font-mono text-[11px] text-ink-3">
          context {formatTokens(used)} / {formatTokens(row.contextWindow)}
          {row.contextWindowAssumed ? <span className="ml-1">(assumed)</span> : null}
        </span>
        <span className="font-mono text-[11px] tabular-nums text-ink-2">{used > 0 ? `${pct.toFixed(0)}%` : "—"}</span>
      </div>
      <div className="mt-1 h-1 overflow-hidden rounded-full bg-tint" aria-hidden="true">
        <div className={cn("h-full rounded-full transition-[width] duration-300", tone)} style={{ width: `${pct}%` }} />
      </div>
      {editing ? (
        <div className="mt-1.5 flex items-center gap-1.5">
          <input
            autoFocus
            aria-label={`Context window for ${row.name}`}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void save();
              if (e.key === "Escape") setEditing(false);
            }}
            inputMode="numeric"
            placeholder="200000"
            className="h-7 min-w-0 flex-1 rounded-md border border-line-strong bg-raised px-2 font-mono text-[11.5px] focus:border-ink"
          />
          <Button size="sm" className="h-7" disabled={busy} onClick={() => void save()}>
            Save
          </Button>
          <Button size="sm" variant="ghost" className="h-7" onClick={() => setEditing(false)}>
            Cancel
          </Button>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => {
            setDraft(String(row.contextWindow));
            setEditing(true);
          }}
          className="mt-1 text-[11px] font-medium text-ink-3 underline decoration-line-strong underline-offset-[3px] transition-colors hover:text-ink"
        >
          Set window
        </button>
      )}
    </div>
  );
}

function PeopleBreakdown({ people, max }: { people: PersonUsage[]; max: number }) {
  return (
    <div>
      <p className={label}>By person</p>
      <ul className="mt-2 space-y-2.5">
        {people.map((p) => {
          const share = max > 0 ? (p.tokens / max) * 100 : 0;
          return (
            <li key={p.id} className="flex items-center gap-2.5">
              {p.id === "unowned" ? (
                <span className="size-6 shrink-0 rounded-[7px] border border-dashed border-line-strong" aria-hidden="true" />
              ) : (
                <Avatar name={p.name} color={p.color} size={24} />
              )}
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="truncate text-[13px] font-medium">{p.name}</span>
                  <span className="shrink-0 font-mono text-[12px] tabular-nums text-ink-2">
                    {formatTokens(p.tokens)} · {formatCost(p.costUsd)}
                  </span>
                </div>
                <div className="mt-1 h-1 overflow-hidden rounded-full bg-tint" aria-hidden="true">
                  <div className="h-full rounded-full bg-ink/70 transition-[width] duration-300" style={{ width: `${share}%` }} />
                </div>
                <p className="mt-0.5 font-mono text-[10.5px] text-ink-3">
                  {p.turns} turn{p.turns === 1 ? "" : "s"} · {p.seats} seat{p.seats === 1 ? "" : "s"}
                </p>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function RecentTable({ turns }: { turns: RecentTurn[] }) {
  if (turns.length === 0) return null;
  return (
    <div>
      <p className={label}>Recent turns</p>
      <div className="mt-2 overflow-x-auto">
        <table className="w-full min-w-[460px] border-collapse text-left font-mono text-[11.5px]">
          <thead>
            <tr className="border-b border-line-strong text-[10px] uppercase tracking-[0.08em] text-ink-3">
              <th className="py-1.5 pr-3 font-normal">Agent</th>
              <th className="py-1.5 pr-3 font-normal">When</th>
              <th className="py-1.5 pr-3 text-right font-normal">In / out</th>
              <th className="py-1.5 pr-3 text-right font-normal">Cached</th>
              <th className="py-1.5 pr-3 text-right font-normal">Cost</th>
              <th className="py-1.5 text-right font-normal">Time</th>
            </tr>
          </thead>
          <tbody>
            {turns.map((t) => (
              <tr key={t.id} className="border-b border-line align-top">
                <td className="py-2 pr-3">
                  <span className="flex items-center gap-1.5">
                    <span className="size-2 shrink-0 rounded-[2px]" style={{ background: t.color }} aria-hidden="true" />
                    <span className="truncate">@{t.agentName}</span>
                    {t.status === "error" || t.status === "cancelled" ? (
                      <span className="text-stop">{t.status === "error" ? "error" : "stopped"}</span>
                    ) : null}
                  </span>
                </td>
                <td className="whitespace-nowrap py-2 pr-3 text-ink-3">
                  {new Date(t.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                </td>
                <td className="whitespace-nowrap py-2 pr-3 text-right tabular-nums">
                  {t.tokensIn != null || t.tokensOut != null
                    ? `${formatTokens(t.tokensIn ?? 0)} / ${formatTokens(t.tokensOut ?? 0)}`
                    : t.tokens != null
                      ? `${formatTokens(t.tokens)} total`
                      : <span className="text-ink-3">not reported</span>}
                </td>
                <td className="whitespace-nowrap py-2 pr-3 text-right tabular-nums text-ink-2">
                  {t.tokensCached && t.tokensIn ? `${Math.round((t.tokensCached / t.tokensIn) * 100)}%` : "—"}
                </td>
                <td className="whitespace-nowrap py-2 pr-3 text-right tabular-nums">{formatCost(t.costUsd ?? 0)}</td>
                <td className="whitespace-nowrap py-2 text-right tabular-nums text-ink-3">{formatDuration(t.durationMs ?? 0)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function UsageDialog({
  open,
  onClose,
  roomId,
  onError,
}: {
  open: boolean;
  onClose: () => void;
  roomId: string;
  onError: (message: string) => void;
}) {
  const [usage, setUsage] = useState<RoomUsage | null>(null);

  const load = useCallback(async () => {
    try {
      const { usage: next } = await call<{ usage: RoomUsage }>(`/api/rooms/${roomId}/usage`, "GET");
      setUsage(next);
    } catch {
      // A transient failure should not empty a panel that is already showing data.
    }
  }, [roomId]);

  useEffect(() => {
    if (!open) return;
    // Deferred so the fetch never resolves into a render during this effect.
    queueMicrotask(() => void load());
    // A background tab does not need a running total refreshed every few seconds.
    const timer = setInterval(() => {
      if (!document.hidden) void load();
    }, 5000);
    return () => clearInterval(timer);
  }, [open, load]);

  const saveWindow = useCallback(
    async (agentId: string, value: number | null) => {
      try {
        await call(`/api/rooms/${roomId}/agents?agent=${encodeURIComponent(agentId)}`, "PATCH", { contextWindow: value });
        await load();
        return true;
      } catch (e) {
        onError(e instanceof Error ? e.message : "Could not save that window.");
        return false;
      }
    },
    [roomId, load, onError],
  );

  const t = usage?.totals;
  const agents = usage?.agents ?? [];
  const seated = agents.filter((a) => a.seated);
  const removed = agents.filter((a) => !a.seated);
  const people = usage?.people ?? [];
  const showPeople = people.length > 1 || (people.length === 1 && people[0].id !== "unowned");
  const peakPerson = Math.max(0, ...people.map((p) => p.tokens));

  return (
    <Dialog open={open} onClose={onClose} label="Usage">
      <div className="flex items-start justify-between gap-4 px-5 pt-5 sm:px-6">
        <div className="flex items-center gap-3">
          <span className="grid size-9 place-items-center rounded-lg border border-line bg-surface">
            <BarChart3 className="size-4" aria-hidden="true" />
          </span>
          <div>
            <h2 className="text-[18px] font-semibold tracking-[-0.02em]">Usage</h2>
            <p className="mt-0.5 text-[13px] text-ink-2">What this room has spent, and where it went.</p>
          </div>
        </div>
        <button
          type="button"
          aria-label="Close"
          onClick={onClose}
          className="-mr-1.5 grid size-8 place-items-center rounded-lg text-ink-2 transition-colors hover:bg-tint hover:text-ink"
        >
          <X className="size-4" aria-hidden="true" />
        </button>
      </div>

      <div className="space-y-6 px-5 py-5 sm:px-6">
        <div className="grid grid-cols-2 gap-4 rounded-xl border border-line bg-surface p-3.5 sm:grid-cols-4">
          <Stat
            title="Tokens"
            value={formatTokens(t?.tokens ?? 0)}
            sub={t ? `${formatTokens(t.tokensIn)} in · ${formatTokens(t.tokensOut)} out` : undefined}
          />
          <Stat
            title="Cache hit"
            value={t?.cacheHitRate != null ? `${Math.round(t.cacheHitRate * 100)}%` : "—"}
            sub={t?.cacheHitRate != null ? `${formatTokens(t.tokensCached)} served from cache` : "nothing reported yet"}
          />
          <Stat
            title="Cost"
            value={formatCost(t?.costUsd ?? 0)}
            sub={
              t && t.costTurns > 0 && t.costTurns < t.turns
                ? `reported on ${t.costTurns} of ${t.turns} turns`
                : t && t.costTurns > 0
                  ? "reported by the CLIs"
                  : "no CLI reported a cost"
            }
          />
          <Stat
            title="Turns"
            value={String(t?.turns ?? 0)}
            sub={
              t && t.turns > 0
                ? `${t.avgTokensPerTurn ? `~${formatTokens(t.avgTokensPerTurn)} tokens each` : "no token data"}${t.failed ? ` · ${t.failed} failed` : ""}`
                : undefined
            }
          />
        </div>

        {usage ? <DailyChart days={usage.daily} /> : null}

        {showPeople ? <PeopleBreakdown people={people} max={peakPerson} /> : null}

        {agents.length === 0 ? (
          <p className="rounded-lg border border-dashed border-line-strong px-3 py-6 text-center text-[13px] text-ink-3">
            {usage === null ? "Reading usage…" : "No agent has taken a turn yet."}
          </p>
        ) : (
          <div>
            <p className={label}>By agent</p>
            <ul className="mt-2 divide-y divide-line border-y border-line">
              {seated.map((row) => (
                <li key={row.agentId} className="py-3" style={{ "--c": row.color } as CSSProperties}>
                  <div className="flex items-center gap-2.5">
                    <Avatar name={row.name} color={row.color} size={24} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-mono text-[13px] font-medium leading-tight">@{row.name}</span>
                      <span className="mt-0.5 block truncate text-[11.5px] leading-tight text-ink-3">
                        {row.model || KINDS[row.kind].label}
                        {row.reportedTurns < row.turns && row.turns > 0 ? ` · ${row.turns - row.reportedTurns} unreported` : ""}
                      </span>
                    </span>
                    <span className="shrink-0 text-right">
                      <span className="block font-mono text-[13px] font-medium tabular-nums leading-tight">
                        {formatTokens(row.tokens)}
                      </span>
                      <span className="mt-0.5 block font-mono text-[11px] leading-tight text-ink-3">
                        {row.turns} turn{row.turns === 1 ? "" : "s"} · {formatCost(row.costUsd)}
                      </span>
                    </span>
                  </div>
                  <div className="pl-[34px]">
                    <ContextBar row={row} onSave={(value) => saveWindow(row.agentId, value)} />
                  </div>
                </li>
              ))}
              {removed.map((row) => (
                <li key={row.agentId} className="flex items-center gap-2.5 py-3 opacity-70">
                  <span className="size-6 shrink-0 rounded-[7px] border border-dashed border-line-strong" aria-hidden="true" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-mono text-[13px] leading-tight">@{row.name}</span>
                    <span className="mt-0.5 block text-[11.5px] leading-tight text-ink-3">seat removed · history kept</span>
                  </span>
                  <span className="shrink-0 text-right font-mono text-[12px] tabular-nums text-ink-2">
                    {formatTokens(row.tokens)} · {formatCost(row.costUsd)}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {usage ? <RecentTable turns={usage.recent} /> : null}

        <p className="rounded-lg bg-tint px-3 py-2.5 text-[11.5px] leading-relaxed text-ink-2">
          Tokens, cost and timing are what each CLI reports for its own turns. A turn with no report counts as a turn
          but adds nothing to the totals, so the figures are a floor, not a guess. <span className="font-medium text-ink">Cache hit</span>{" "}
          is the share of prompt tokens served from the provider&rsquo;s cache, which is billed far lower.{" "}
          <span className="font-medium text-ink">Context</span> is the largest prompt in a turn against the model&rsquo;s window.
          Windows marked <span className="font-mono">assumed</span> are a model-family estimate; set the real one if your
          provider or deployment differs. Days are UTC.
        </p>
      </div>
      <div className="flex justify-end border-t border-line px-5 py-3 sm:px-6">
        <Button variant="outline" onClick={onClose}>Done</Button>
      </div>
    </Dialog>
  );
}
