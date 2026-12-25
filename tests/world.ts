// A whole app in one test: PGlite, the fake TMS, the write service, the engine and the scheduler,
// with no LLM. Used by the flow tests and by eval/run.ts.
import { now, runClockFrom, useRealClock } from '../src/clock.ts';
import { createEngine } from '../src/chat/engine.ts';
import { createCipher, createPhoneHasher } from '../src/crypto.ts';
import type { Db } from '../src/db/client.ts';
import * as q from '../src/db/queries.ts';
import type { LlmReader } from '../src/read/reader.ts';
import { DEFAULT_CLOSES } from '../src/rules/dates.ts';
import { createScheduler, type Timers } from '../src/scheduler.ts';
import { ingestNdr } from '../src/sync/ingest.ts';
import { createTmsClient, type TmsTenant } from '../src/tms/client.ts';
import { Limiter } from '../src/tms/limiter.ts';
import { createWriteService } from '../src/write/service.ts';
import { FakeTms } from './fake-tms.ts';
import { testDb } from './pglite.ts';

export const KEY = 'tms_world_key';
const FAST = { retryWaitsMs: [20, 40, 80, 160], readbackReserveMs: 300, leaseRetryMs: 20, callTimeoutMs: 300, backgroundRunMs: 1500, lastTryMs: 1000 };

export type ChatOptions = Parameters<FakeTms['addNdr']>[1];

// A timer the test fires by hand. `ms` is the wait the scheduler asked for, null when none is set.
export function manualTimers(): Timers & { ms: number | null } {
  const t = {
    ms: null as number | null,
    set: (_fn: () => void, ms: number) => {
      t.ms = ms;
      return 1;
    },
    clear: () => {
      t.ms = null;
    },
  };
  return t;
}

// Moves the test clock forward.
export function jump(ms: number): void {
  runClockFrom(new Date(now().getTime() + ms).toISOString());
}

export async function makeWorld(opts: { now?: string; llm?: LlmReader | null } = {}) {
  runClockFrom(opts.now ?? '2026-12-23T10:00:00+05:30');
  const db: Db = await testDb();
  const fake = new FakeTms();
  fake.addTenant(KEY);
  const tenantId = await q.insertTenant(db, { kind: 'own', name: 'world', apiKeyHash: 'h', apiKeyEnc: 'e' });
  const tenant: TmsTenant = { apiKey: KEY, limiter: new Limiter({ max: 28, windowMs: 61_000, pollShare: 14 }) };
  // One app copy: its own TMS client, rate limiter, write service, engine and scheduler.
  // Copies share the database and the TMS, but not their memory.
  function copy(instanceId: string, o: { fetch?: typeof fetch; tenant?: TmsTenant; db?: Db } = {}) {
    const cdb = o.db ?? db;
    const own = o.tenant ?? { apiKey: KEY, limiter: new Limiter({ max: 28, windowMs: 61_000, pollShare: 14 }) };
    const tenantFor = async () => own;
    const tms = createTmsClient({ baseUrl: fake.baseUrl, timeoutMs: 300, fetch: o.fetch ?? fake.fetch });
    const timers = manualTimers();
    const scheduler = createScheduler({ db: cdb, timers, reloadAfterMs: 0 });
    const writes = createWriteService({ db: cdb, tms, tenantFor, instanceId, timing: FAST, onDue: scheduler.write });
    const engine = createEngine({ db: cdb, tms, tenantFor, writes, llm: opts.llm ?? null, closes: DEFAULT_CLOSES, onTimerSet: scheduler.timer });
    scheduler.connect({ engine, writes });

    // Runs every due item, jumping the clock to the next due time, until nothing is left
    // or the next item is more than `withinMs` away.
    async function drain(withinMs = 60 * 60_000): Promise<void> {
      for (let i = 0; i < 100; i++) {
        const at = scheduler.next();
        if (at === null || at - now().getTime() > withinMs) return;
        if (at > now().getTime()) jump(at - now().getTime());
        await scheduler.runDue();
      }
      throw new Error('drain: still busy after 100 rounds');
    }
    return { tms, writes, engine, scheduler, timers, drain };
  }
  const main = copy('world', { tenant });
  const { tms, writes, engine, scheduler, timers, drain } = main;
  const hashPhone = createPhoneHasher(Buffer.alloc(32, 1).toString('base64'), []);
  const { encrypt } = createCipher(Buffer.alloc(32, 1).toString('base64'));

  // `allowedActions` sets the brand's actions before the chat starts (section 8.11).
  async function chat(o: ChatOptions = {}, deadlineMs = 5000, allowedActions?: string[]) {
    const ndr = fake.addNdr(KEY, { brand: 'boAt', ...o });
    const record = (await tms.findNdr(tenant, ndr.awb, { priority: 2 }))!;
    const ids = await ingestNdr(db, { hashPhone, encrypt, pilotBrands: ['boAt'] }, tenantId, record, 'eval');
    if (allowedActions) {
      await db`update brands set allowed_actions = string_to_array(${allowedActions.join(',')}, ',') where name = ${record.brand}`;
    }
    const start = await engine.startConversation({ tenantId, ...ids, source: 'eval' });
    const conversationId = start.conversationId;
    return {
      awb: ndr.awb,
      shipmentId: ids.shipmentId,
      conversationId,
      opening: start.messages,
      say: async (text: string) =>
        (await engine.handleCustomerMessage(conversationId, text, { deadlineAt: now().getTime() + deadlineMs })).messages,
      conv: async () =>
        (await db<{ state: string; mode: string; pending_field: string | null; outcome: string | null; handoff_reason: string | null; close_reason: string | null; unclear_count: number }>`
          select state, mode, pending_field, outcome, handoff_reason, close_reason, unclear_count::int as unclear_count
          from conversations where id = ${conversationId}`)[0]!,
      proposal: async () => q.openProposal(db, conversationId),
      tms: () => fake.shipment(KEY, ndr.awb)!,
    };
  }

  return {
    db, fake, engine, writes, scheduler, timers, drain, copy, tenantId, chat,
    end: async () => {
      await db.end();
      useRealClock();
    },
  };
}
