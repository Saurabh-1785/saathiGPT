// Runs reminders, hand-offs and background write retries when they are due (sections 3.3, 3.4, 5.4).
// One timer over an in-memory list. The list is filled from the database at start and by the
// engine and the write service while the app runs, so the scheduler never polls the database:
// with nothing due, no timer is set and no query is sent (rule 9).
//
// Two app copies can run at once during a deploy. Each has its own list, so both may fire for the
// same item. The engine locks the conversation row and checks again before it sends a reminder,
// and the write service claims a write row before it sends it, so only one copy acts.
import { now } from './clock.ts';
import type { Db } from './db/client.ts';
import * as q from './db/queries.ts';
import type { Engine } from './chat/engine.ts';
import { log } from './log.ts';
import type { WriteService } from './write/service.ts';

export type Timers = { set(fn: () => void, ms: number): unknown; clear(handle: unknown): void };

type Kind = 'timer' | 'write';
type Item = { kind: Kind; id: string; at: number };

// setTimeout takes at most about 24.8 days.
const MAX_WAIT_MS = 2 ** 31 - 1;
const RETRY_AFTER_ERROR_MS = 60_000;
// After a restart, a write first sent longer ago than this is only read back (section 3.3).
const OLD_WRITE_MS = 15 * 60_000;
// The old copy keeps working for up to 10 s during a deploy, so load the lists once more after that.
const RELOAD_AFTER_MS = 30_000;

const realTimers: Timers = {
  set: (fn, ms) => setTimeout(fn, ms).unref(),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export function createScheduler(o: { db: Db; timers?: Timers; reloadAfterMs?: number }) {
  const timers = o.timers ?? realTimers;
  const reloadAfterMs = o.reloadAfterMs ?? RELOAD_AFTER_MS;
  const items = new Map<string, Item>();
  let workers: { engine: Engine; writes: WriteService } | null = null;
  let handle: unknown = null;
  let armedFor: number | null = null;
  let running: Promise<void> | null = null;
  let stopped = false;

  function put(kind: Kind, id: string, at: Date | null): void {
    const key = `${kind}:${id}`;
    if (at) items.set(key, { kind, id, at: at.getTime() });
    else items.delete(key);
    arm();
  }

  function next(): number | null {
    let first: number | null = null;
    for (const item of items.values()) if (first === null || item.at < first) first = item.at;
    return first;
  }

  // One timer, for the earliest item only.
  function arm(): void {
    if (running || stopped) return;
    const at = next();
    if (at === armedFor) return;
    if (handle !== null) timers.clear(handle);
    handle = null;
    armedFor = at;
    if (at === null) return;
    handle = timers.set(() => {
      handle = null;
      armedFor = null;
      void runDue();
    }, Math.min(MAX_WAIT_MS, Math.max(0, at - now().getTime())));
  }

  function earliestDue(): Item | undefined {
    let first: Item | undefined;
    for (const item of items.values()) if (item.at <= now().getTime() && (!first || item.at < first.at)) first = item;
    return first;
  }

  // Every due item, oldest first, one at a time, so a customer request is never kept waiting long.
  function runDue(): Promise<void> {
    running ??= runAll().finally(() => {
      running = null;
      arm();
    });
    return running;
  }

  async function runAll(): Promise<void> {
    for (let item = earliestDue(); item && !stopped; item = earliestDue()) {
      items.delete(`${item.kind}:${item.id}`);
      await runOne(item);
    }
  }

  async function runOne(item: Item): Promise<void> {
    const w = workers!;
    try {
      if (item.kind === 'timer') return void (await w.engine.onTimer(item.id));
      const result = await w.writes.retryDue(item.id);
      if (result?.settled && result.conversationId) await w.engine.onWritesSettled(result.conversationId);
    } catch (error) {
      log.error('scheduler_item_failed', { code: item.kind, error });
      if (!items.has(`${item.kind}:${item.id}`)) put(item.kind, item.id, new Date(now().getTime() + RETRY_AFTER_ERROR_MS));
    }
  }

  async function load(): Promise<void> {
    for (const t of await q.dueTimers(o.db)) put('timer', t.id, t.at);
    for (const w of await q.openWrites(o.db)) put('write', w.id, w.at ?? now());
  }

  // Section 16.9, after the database answers: old unclear writes are read back, then every
  // timer and write is loaded and the overdue ones run, oldest first.
  async function start(): Promise<void> {
    const w = workers!;
    for (const id of await q.oldUnclearWrites(o.db, new Date(now().getTime() - OLD_WRITE_MS))) {
      try {
        const result = await w.writes.retryDue(id, { atStart: true });
        if (result?.settled && result.conversationId) await w.engine.onWritesSettled(result.conversationId);
      } catch (error) {
        log.error('old_write_readback_failed', { error });
      }
    }
    await load();
    await runDue();
    if (reloadAfterMs > 0) {
      setTimeout(() => {
        if (!stopped) load().catch((error: unknown) => log.error('scheduler_reload_failed', { error }));
      }, reloadAfterMs).unref();
    }
  }

  return {
    // The engine and the write service tell the scheduler about every due time they set or clear.
    timer: (conversationId: string, at: Date | null) => put('timer', conversationId, at),
    write: (writeId: string, at: Date | null) => put('write', writeId, at),
    connect: (w: { engine: Engine; writes: WriteService }) => {
      workers = w;
    },
    start,
    runDue,
    next,
    stop: () => {
      stopped = true;
      if (handle !== null) timers.clear(handle);
      handle = null;
    },
  };
}

export type Scheduler = ReturnType<typeof createScheduler>;
