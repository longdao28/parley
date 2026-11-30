import type { RoomEvent } from "./types";

type Listener = (event: RoomEvent) => void;

/**
 * In-process fan-out. Postgres is the source of truth; this only carries
 * live events from whoever wrote them to whoever is watching, and wakes
 * agents that are long-polling for a turn.
 */
class Bus {
  private rooms = new Map<string, Set<Listener>>();
  private wakers = new Map<string, Set<() => void>>();

  subscribe(roomId: string, fn: Listener): () => void {
    let set = this.rooms.get(roomId);
    if (!set) {
      set = new Set();
      this.rooms.set(roomId, set);
    }
    set.add(fn);
    return () => {
      set.delete(fn);
      if (set.size === 0) this.rooms.delete(roomId);
    };
  }

  publish(roomId: string, event: RoomEvent): void {
    const set = this.rooms.get(roomId);
    if (!set) return;
    for (const fn of [...set]) {
      try {
        fn(event);
      } catch {
        // a broken subscriber must not take the others down
      }
    }
  }

  wake(agentId: string): void {
    const set = this.wakers.get(agentId);
    if (set) for (const fn of [...set]) fn();
  }

  /** Resolves when the agent is woken, the timeout passes, or the request is aborted. */
  waitForWake(agentId: string, ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      let set = this.wakers.get(agentId);
      if (!set) {
        set = new Set();
        this.wakers.set(agentId, set);
      }
      const waiters = set;
      const done = () => {
        clearTimeout(timer);
        waiters.delete(done);
        if (waiters.size === 0) this.wakers.delete(agentId);
        signal?.removeEventListener("abort", done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      waiters.add(done);
      signal?.addEventListener("abort", done, { once: true });
    });
  }
}

const g = globalThis as typeof globalThis & { __parleyBus?: Bus };

export const bus: Bus = g.__parleyBus ?? (g.__parleyBus = new Bus());
