// The whole app as server.ts builds it, with its real waits, on a clock the test controls. The timers
// and the date are fake, for the app and for Postgres (PGlite) too, so a case that takes 20 minutes
// runs in a second. Time moves only when the app has nothing left to do but wait.
import { afterEach, beforeEach, expect, vi } from 'vitest';
import { useRealClock } from '../src/clock.ts';
import { loadConfig } from '../src/config.ts';
import type { Db } from '../src/db/client.ts';
import { buildServer, createServices } from '../src/server.ts';
import { FakeTms } from './fake-tms.ts';
import { testDb } from './pglite.ts';

export const WED_10 = '2026-12-23T10:00:00+05:30';
export const KEY_A = 'judge_key_a';
export const KEY_B = 'judge_key_b';
export const SHARED_PHONE = '9876500000';
const key32 = (n: number) => Buffer.alloc(32, n).toString('base64');
const ENV: Record<string, string> = {
  NODE_ENV: 'test', PUBLIC_URL: 'http://localhost:8080', DATABASE_URL: 'postgresql://test:test@localhost:5432/test',
  TMS_BASE_URL: 'https://tms.test', TMS_API_KEY: 'tms_own_key', TMS_WEBHOOK_SECRET: 'w'.repeat(40),
  ENCRYPTION_KEY: key32(1), PHONE_HASH_KEY: key32(2), SESSION_SECRET: key32(3),
  EVAL_HOOKS_ENABLED: 'true', SHARED_TEST_PHONES: SHARED_PHONE, LLM_MODEL: 'off', SYNC_ENABLED: 'false',
};

// Counts the queries that are running now, and keeps the time of each.
function counting(db: Db) {
  let running = 0;
  const times: number[] = [];
  const run = async <T>(work: Promise<T>): Promise<T> => {
    running++;
    times.push(Date.now());
    try {
      return await work;
    } finally {
      running--;
    }
  };
  const tag = (strings: TemplateStringsArray, ...values: any[]) => run(db(strings, ...values));
  const counted = Object.assign(tag, {
    query: (text: string, values: any[]) => run(db.query(text, values)),
    begin: <T>(fn: (tx: Db) => Promise<T>) => run(db.begin(fn)),
    unsafe: (text: string) => run(db.unsafe(text)), end: db.end,
  }) as Db;
  return { db: counted, busy: () => running > 0, times };
}

export async function timedApp(iso = WED_10, env: Record<string, string> = {}) {
  const raw = await testDb();
  vi.useFakeTimers({ now: new Date(iso), toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  useRealClock();
  const { db, busy, times } = counting(raw);
  const fake = new FakeTms();
  for (const key of ['tms_own_key', KEY_A, KEY_B]) fake.addTenant(key);
  const services = createServices({ config: loadConfig({ ...ENV, ...env }), db, tmsFetch: fake.fetch, instanceId: 'timed' });
  const app = buildServer(services);

  // Everything that can run without time passing has run.
  async function idle(): Promise<void> {
    for (let quiet = 0; quiet < 5; ) {
      await new Promise((r) => setImmediate(r));
      quiet = busy() ? 0 : quiet + 1;
    }
  }

  // Lets time pass, timer by timer, until this work is done.
  async function done<T>(work: Promise<T>): Promise<T> {
    let settled = false;
    work.then(() => (settled = true), () => (settled = true));
    for (;;) {
      await idle();
      if (settled) return work;
      if (vi.getTimerCount() === 0) throw new Error('the app waits for something that is not a timer');
      await vi.advanceTimersToNextTimerAsync();
    }
  }
  const pass = (ms: number) => done(new Promise<void>((r) => setTimeout(r, ms)));

  const post = (url: string, payload: object) => app.inject({ method: 'POST', url: `/api/eval/conversations${url}`, payload });
  // Reads the migration files, so it needs real time and no timer.
  await app.ready();
  await services.ready();
  await services.background();

  // A chat through the first test hook.
  async function chat(key: string, o: Parameters<FakeTms['addNdr']>[1] = {}) {
    const ndr = fake.addNdr(key, { language: 'en', city: 'Pune', ...o });
    const started = await done(post('', { awb: ndr.awb, tms_api_key: key }));
    expect(started.statusCode).toBe(200);
    const id: string = started.json().conversation_id;
    // Not awaited to the end by itself: use done(), or start several first.
    const say = async (text: string): Promise<string[]> => {
      const res = await post(`/${id}/messages`, { text });
      expect(res.statusCode).toBe(200);
      return res.json().messages.map((m: { text: string }) => m.text);
    };
    return {
      id, awb: ndr.awb, key,
      say,
      ask: (text: string) => done(say(text)),
      tms: () => fake.shipment(key, ndr.awb)!,
      booked: () => fake.shipment(key, ndr.awb)!.timeline.filter((e) => e.event === 'REATTEMPT_SCHEDULED'),
      conv: async () => (await raw<Record<string, any>>`select state, outcome, handoff_reason, draft from conversations where id = ${id}`)[0]!,
      writes: () => raw<{ id: string; kind: string; status: string; attempts: number; confirmed_by: string | null; last_error: string | null }>`
        select id, kind, status, attempts::int as attempts, confirmed_by, last_error from tms_writes where conversation_id = ${id} order by created_at, step`,
      bot: async () => (await raw<{ template_key: string }>`
        select template_key from messages where conversation_id = ${id} and sender = 'agent' order by seq`).map((m) => m.template_key),
      calls: () => fake.requests.filter((r) => r.path.includes(ndr.awb)),
    };
  }

  // The times at which the database had to wake up since `from`: Neon sleeps after 5 minutes with no query.
  function wakeUps(from: number): number[] {
    const since = times.filter((t) => t >= from);
    return since.filter((t, i) => i === 0 || t - since[i - 1]! > 5 * 60_000);
  }

  return {
    db: raw, fake, app, services, done, pass, post, chat, wakeUps,
    end: async () => {
      services.stop();
      await app.close();
      vi.useRealTimers();
      useRealClock();
    },
  };
}

export type TimedApp = Awaited<ReturnType<typeof timedApp>>;
export type TimedChat = Awaited<ReturnType<TimedApp['chat']>>;

// One app per test. No test may break the TMS limit.
export function useTimedApp(iso?: string, env?: Record<string, string>): () => TimedApp {
  let a: TimedApp;
  beforeEach(async () => {
    a = await timedApp(iso, env);
  });
  afterEach(async () => {
    const breaks = a.fake.limitBreaks;
    await a.end();
    expect(breaks).toEqual([]);
  });
  return () => a;
}
