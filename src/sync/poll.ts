// The first import, the 10-minute poll, the 6-hour full read (section 3.1) and the webhook hint
// (section 9.3), for our own TMS key only.
//
// The TMS lists open NDRs oldest first and adds new ones at the end (docs/tms-findings.md, check 10).
// - The first import reads forward and saves sync_state.next_page after each page, so a stop
//   continues from there. Only it is limited by MAX_AUTO_OPEN.
// - A poll reads from the last page backwards until a page holds nothing new, then saves the new
//   NDRs oldest first. If the app stops while saving, the unsaved ones are the newest, so the next
//   poll still finds them before it reaches a page it fully knows.
// - The ids of saved NDRs are kept in memory: a poll that finds nothing new sends no query (rule 9).
// - A saved NDR with no chat is not lost: the first job after a start and the 6-hour full read
//   contact every open one that passes the gates, within MAX_AUTO_OPEN for first-import NDRs.
import type { Engine } from '../chat/engine.ts';
import { optedOut, Refusal } from '../chat/refusal.ts';
import { now } from '../clock.ts';
import type { Db } from '../db/client.ts';
import * as q from '../db/queries.ts';
import { log } from '../log.ts';
import type { Timers } from '../scheduler.ts';
import type { CallOptions, TmsClient, TmsTenant } from '../tms/client.ts';
import type { Ndr } from '../tms/schemas.ts';
import { type Ingested, mayContact } from './ingest.ts';
import { awbFromHint } from './webhook.ts';

const PAGE_SIZE = 50;
const FULL_READ_EVERY_MS = 6 * 60 * 60_000;
// A webhook with no AWB runs a poll at most this often.
const HINT_POLL_GAP_MS = 2 * 60_000;
const POLL = { priority: 5 } as const;
const FETCH = { priority: 2 } as const;

const realTimers: Timers = {
  set: (fn, ms) => setTimeout(fn, ms).unref(),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export type SyncDeps = {
  db: Db;
  tms: TmsClient;
  ingest: (tenantId: string, ndr: Ndr, source: 'poll' | 'webhook' | 'demo', firstImport?: boolean) => Promise<Ingested>;
  engine: Pick<Engine, 'startConversation'>;
  maxAutoOpen: number;
  intervalMs: number;
  startDelayMs: number;
  // SYNC_ENABLED. When false, a webhook with an AWB still fetches it, but nothing polls.
  pollsEnabled?: boolean;
  timers?: Timers;
};

export function createSync(d: SyncDeps) {
  const timers = d.timers ?? realTimers;
  const pollsEnabled = d.pollsEnabled ?? true;
  const known = new Set<string>();
  const fetching = new Set<string>();
  const queues = new Map<string, Promise<unknown>>();
  const pending = new Set<Promise<unknown>>();
  let own: { tenantId: string; tenant: TmsTenant } | null = null;
  let importDone = false;
  let nextPage = 1;
  let lastPage = 1;
  let lastFullAt = now().getTime();
  let lastHintPollAt = -Infinity;
  let running: Promise<void> | null = null;
  let handle: unknown = null;
  let stopped = true;
  let recoverFirst = false;
  // For the console's sync status and its red banner (section 10.1).
  let startedAt: number | null = null;
  let lastSuccessAt: number | null = null;
  // Of the first import; null until a page has been read since the start.
  let pagesLeft: number | null = null;

  function me(): { tenantId: string; tenant: TmsTenant } {
    if (!own) throw new Error('sync is not loaded');
    return own;
  }

  function track<T>(p: Promise<T>): Promise<T> {
    pending.add(p);
    p.then(() => pending.delete(p), () => pending.delete(p));
    return p;
  }

  // One NDR at a time, so the webhook, the poll and the demo page never race on the same NDR.
  function oneAtATime<T>(ndrId: string, fn: () => Promise<T>): Promise<T> {
    const run = (queues.get(ndrId) ?? Promise.resolve()).then(fn, fn);
    const tail = run.catch(() => {});
    queues.set(ndrId, tail);
    void tail.then(() => {
      if (queues.get(ndrId) === tail) queues.delete(ndrId);
    });
    return run;
  }

  // Once, after the database answers: the saved NDR ids and where the first import stopped.
  async function load(o: { tenantId: string; tenant: TmsTenant }): Promise<void> {
    own = o;
    for (const id of await q.knownNdrIds(d.db, o.tenantId)) known.add(id);
    const state = await q.syncState(d.db, o.tenantId);
    importDone = state.import_done;
    nextPage = state.next_page;
    lastPage = Math.max(1, Math.ceil(known.size / PAGE_SIZE));
  }

  // Steps 2 to 6 of section 3.1 for one NDR. A known id ends here, with no database call.
  async function receive(ndr: Ndr, source: 'poll' | 'webhook', maxOpen: number | null): Promise<void> {
    if (known.has(ndr.ndr_id)) return;
    await oneAtATime(ndr.ndr_id, async () => {
      if (known.has(ndr.ndr_id)) return;
      const { tenantId } = me();
      // Only the first import passes a limit.
      const ids = await d.ingest(tenantId, ndr, source, maxOpen !== null);
      known.add(ndr.ndr_id);
      if (!ids.isNew || ndr.status === 'closed') return;
      const gate = { tenantId, shipmentId: ids.shipmentId, ndrId: ids.ndrId };
      if (await mayContact(d.db, gate, maxOpen)) await d.engine.startConversation({ ...gate, source: 'live' });
    });
  }

  // `rows` oldest first.
  async function saveAll(rows: Ndr[], maxOpen: number | null): Promise<void> {
    const fresh = rows.filter((n) => !known.has(n.ndr_id));
    if (fresh.length === 0) return;
    for (const ndr of fresh) await receive(ndr, 'poll', maxOpen);
    await q.noteNewNdrs(d.db, me().tenantId);
  }

  async function firstImport(): Promise<void> {
    const { tenantId, tenant } = me();
    if (importDone) return;
    await d.tms.listOpenNdrs(tenant, nextPage, async (page, rows, next, total) => {
      await saveAll(rows, d.maxAutoOpen);
      if (rows.length) lastPage = page;
      nextPage = next ?? page;
      importDone = next === null;
      pagesLeft = next === null ? 0 : Math.max(1, Math.ceil(total / PAGE_SIZE) - page);
      await q.saveImportPage(d.db, tenantId, nextPage, importDone);
    }, POLL);
  }

  async function poll(): Promise<void> {
    if (!importDone) return firstImport();
    const { tenant } = me();
    let res = await d.tms.openNdrPage(tenant, lastPage, POLL);
    const last = Math.max(1, Math.ceil(res.total / res.per_page));
    if (last !== lastPage) res = await d.tms.openNdrPage(tenant, last, POLL);
    lastPage = last;

    const pages: Ndr[][] = [];
    for (let page = last; ; ) {
      if (res.data.every((n) => known.has(n.ndr_id))) break;
      pages.unshift(res.data);
      if (page === 1) break;
      page--;
      res = await d.tms.openNdrPage(tenant, page, POLL);
    }
    await saveAll(pages.flat(), null);
  }

  // The safety net: every page, from the first, then every open NDR still without a chat.
  async function fullRead(): Promise<void> {
    const rows: Ndr[] = [];
    await d.tms.listOpenNdrs(me().tenant, 1, async (page, data) => {
      rows.push(...data);
      if (data.length) lastPage = page;
    }, POLL);
    lastFullAt = now().getTime();
    await saveAll(rows, null);
    await recover(new Set(rows.map((n) => n.ndr_id)));
  }

  // Is this saved NDR still open in the TMS? From the list just read, or else one read per NDR.
  async function stillOpen(n: { tms_ndr_id: string; awb: string }, openNow?: Set<string>, how: CallOptions = POLL): Promise<boolean> {
    if (openNow) return openNow.has(n.tms_ndr_id);
    const ndr = await d.tms.findNdr(me().tenant, n.awb, how);
    return ndr !== null && ndr.ndr_id === n.tms_ndr_id && ndr.status !== 'closed';
  }

  // Saved NDRs with no chat that pass the gates now (section 3.1, step 4). First-import NDRs only
  // fill the places MAX_AUTO_OPEN leaves free; an NDR the TMS closed is saved as closed.
  async function recover(openNow?: Set<string>): Promise<void> {
    const { tenantId } = me();
    const saved = await q.uncontactedNdrs(d.db, tenantId);
    if (saved.length === 0) return;
    const old = new Set(await q.oldCustomerNdrs(d.db));
    const waiting = saved.filter((n) => !old.has(n.id));
    let free = d.maxAutoOpen - (await q.liveOpenCount(d.db, tenantId));
    for (const n of waiting) {
      if (n.first_import && free <= 0) break;
      if (!(await stillOpen(n, openNow))) {
        await q.markNdrClosed(d.db, n.id);
        continue;
      }
      const started = await oneAtATime(n.tms_ndr_id, async () => {
        const gate = { tenantId, shipmentId: n.shipment_id, ndrId: n.id };
        if (!(await mayContact(d.db, gate, n.first_import ? d.maxAutoOpen : null))) return false;
        await d.engine.startConversation({ ...gate, source: 'live' });
        return true;
      });
      if (started) free--;
    }
  }

  // One sync job at a time; a second asks to share the one running.
  function exclusive(work: () => Promise<void>): Promise<void> {
    running ??= work()
      .then(() => void (lastSuccessAt = now().getTime()))
      .catch((error: unknown) => log.error('sync_failed', { error }))
      .finally(() => {
        running = null;
      });
    return track(running);
  }

  async function nextJob(): Promise<void> {
    if (recoverFirst) {
      recoverFirst = false;
      await recover().catch((error: unknown) => log.error('sync_recover_failed', { error }));
    }
    if (!importDone) return firstImport();
    if (now().getTime() - lastFullAt >= FULL_READ_EVERY_MS) return fullRead();
    return poll();
  }

  function schedule(ms: number): void {
    if (stopped) return;
    if (handle !== null) timers.clear(handle);
    handle = timers.set(() => {
      handle = null;
      void track(exclusive(nextJob).then(() => schedule(d.intervalMs)));
    }, ms);
  }

  async function fetchAwb(awb: string): Promise<void> {
    if (fetching.has(awb)) return;
    fetching.add(awb);
    try {
      const ndr = await d.tms.findNdr(me().tenant, awb, FETCH);
      if (ndr && ndr.status !== 'closed') await receive(ndr, 'webhook', null);
    } catch (error) {
      log.error('webhook_fetch_failed', { error });
    } finally {
      fetching.delete(awb);
    }
  }

  return {
    load,
    firstImport,
    poll,
    fullRead,
    recover,

    start(): void {
      if (!pollsEnabled) return;
      stopped = false;
      recoverFirst = true;
      lastFullAt = now().getTime();
      startedAt = now().getTime();
      schedule(d.startDelayMs);
    },

    // From memory. `startedAt` is null while nothing polls (SYNC_ENABLED=false, or not started yet).
    status: () => ({ startedAt, lastSuccessAt, imported: known.size, importDone, pagesLeft: importDone ? 0 : pagesLeft }),

    stop(): void {
      stopped = true;
      if (handle !== null) timers.clear(handle);
      handle = null;
    },

    // A webhook call. Only an AWB is taken from it; anything else only asks for a poll.
    hint(body: unknown): Promise<void> {
      const awb = awbFromHint(body);
      if (awb) return track(fetchAwb(awb));
      if (!pollsEnabled || now().getTime() - lastHintPollAt < HINT_POLL_GAP_MS) return Promise.resolve();
      lastHintPollAt = now().getTime();
      return exclusive(nextJob);
    },

    // A demo NDR (section 9.5): saved and started at once, with no start gates. If the webhook
    // already started it, that chat is the answer.
    startDemo(ndr: Ndr): Promise<string> {
      return oneAtATime(ndr.ndr_id, async () => {
        const { tenantId } = me();
        const ids = await d.ingest(tenantId, ndr, 'demo');
        known.add(ndr.ndr_id);
        const live = await q.liveConversationForNdr(d.db, ids.ndrId);
        if (live) return live;
        const started = await d.engine.startConversation({ tenantId, shipmentId: ids.shipmentId, ndrId: ids.ndrId, source: 'demo' });
        return started.conversationId;
      });
    },

    // The backup of the demo page: a saved NDR that src/sync/demo.ts has claimed. Null when the TMS has closed
    // it, or when the sync or a person started a chat on it a moment ago. The parcel itself is not changed.
    startDemoOnSaved(n: q.ClaimedNdr, language: 'en' | 'hi' | 'ta' | null, how: CallOptions): Promise<string | null> {
      return oneAtATime(n.tms_ndr_id, async () => {
        if (!(await stillOpen(n, undefined, how))) {
          await q.markNdrClosed(d.db, n.id);
          return null;
        }
        if ((await q.newestNdr(d.db, n.shipment_id))!.has_chat || (await q.shipmentOptedOut(d.db, n.shipment_id))) return null;
        const { tenantId } = me();
        return (await d.engine.startConversation({ tenantId, shipmentId: n.shipment_id, ndrId: n.id, source: 'demo', language })).conversationId;
      });
    },

    // "Start chat" in the console (section 9.7): the customer is contacted now, whatever the brand and
    // the open-chat limit say, but never after STOP, twice for one NDR, or for an NDR the TMS closed.
    async startByHand(shipmentId: string, deadlineAt: number): Promise<string> {
      const wanted = await q.newestNdr(d.db, shipmentId);
      if (!wanted) throw new Refusal('not_found', 'Not found.');
      return oneAtATime(wanted.tms_ndr_id, async () => {
        const { tenantId } = me();
        const n = (await q.newestNdr(d.db, shipmentId))!;
        if (await q.shipmentOptedOut(d.db, shipmentId)) throw optedOut();
        if (n.has_chat || n.tenant_id !== tenantId) throw new Refusal('wrong_state', 'This shipment already has a chat.');
        if (!(await stillOpen(n, undefined, { ...FETCH, deadlineAt }))) {
          await q.markNdrClosed(d.db, n.id);
          throw new Refusal('wrong_state', 'The TMS has closed this NDR.');
        }
        return (await d.engine.startConversation({ tenantId, shipmentId, ndrId: n.id, source: 'live' })).conversationId;
      });
    },

    // Runs work in the background, counted by whenIdle().
    later(work: () => Promise<void>): void {
      void track(work().catch((error: unknown) => log.error('sync_failed', { error })));
    },

    // For tests and shutdown: resolves when no sync work is left.
    async whenIdle(): Promise<void> {
      while (pending.size) await Promise.allSettled([...pending]);
    },
  };
}

export type Sync = ReturnType<typeof createSync>;
