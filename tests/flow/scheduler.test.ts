// Section 15.4 and 15.5 for the scheduler: R5, R6, R9, S3, S6, W1 to W3, and the owner's five extra
// cases for task 11. PGlite, the fake TMS and whole app copies (engine, write service, scheduler).
// Time moves with jump(); the scheduler's one timer is fired by hand with runDue().
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { render } from '../../src/chat/templates.ts';
import { now } from '../../src/clock.ts';
import type { Db } from '../../src/db/client.ts';
import * as q from '../../src/db/queries.ts';
import { createScheduler } from '../../src/scheduler.ts';
import { jump, makeWorld, manualTimers } from '../world.ts';

let w: Awaited<ReturnType<typeof makeWorld>>;
type Chat = Awaited<ReturnType<typeof w.chat>>;

const MIN = 60_000;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

beforeEach(async () => {
  w = await makeWorld();
});
afterEach(async () => {
  expect(w.fake.limitBreaks).toEqual([]);
  await w.end();
});

const bookings = (c: Chat) => c.tms().timeline.filter((e) => e.event === 'REATTEMPT_SCHEDULED');
const botKeys = async (c: Chat) =>
  (await w.db<{ template_key: string }>`
    select template_key from messages where conversation_id = ${c.conversationId} and sender = 'agent' order by seq`).map((m) => m.template_key);
const writeRows = () => w.db<{ id: string; kind: string; status: string; attempts: number; confirmed_by: string | null; background_tries: number }>`
  select id, kind, status, attempts, confirmed_by, background_tries from tms_writes order by created_at`;
const reattempts = () => w.fake.writesTo('reattempt');
const timerRow = async (c: Chat) =>
  (await w.db<{ next_action: string | null; next_action_at: Date | null; reminder_count: number }>`
    select next_action, next_action_at, reminder_count::int as reminder_count from conversations where id = ${c.conversationId}`)[0]!;

// A chat waiting for "yes" to a booking for tomorrow morning.
async function confirming(deadlineMs = 5000): Promise<Chat> {
  const c = await w.chat({ reason: 'CUSTOMER_NOT_REACHABLE', city: 'Delhi', language: 'en' }, deadlineMs);
  await c.say('tomorrow morning');
  expect((await c.conv()).state).toBe('confirming');
  return c;
}

async function until(check: () => Promise<boolean>, ms = 3000): Promise<void> {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) if (await check()) return;
  throw new Error('until: timed out');
}

// A Db that counts every query and transaction it is given.
function counting(db: Db) {
  let n = 0;
  const tag = ((strings: TemplateStringsArray, ...values: Parameters<Db>[1][]) => {
    n++;
    return db(strings, ...values);
  }) as Db;
  return {
    db: Object.assign(tag, {
      begin: <T>(fn: (tx: Db) => Promise<T>) => {
        n++;
        return db.begin(fn);
      },
      unsafe: db.unsafe,
      end: db.end,
    }),
    count: () => n,
  };
}

describe('background retries (section 3.3)', () => {
  it('R5: every TMS call fails: "noted", then 5 background retries with the same key, then needs_human and no booking', async () => {
    const c = await confirming();
    w.fake.failBefore(999);
    expect(await c.say('yes')).toEqual([render('write.noted', 'en')]);
    expect((await c.conv()).state).toBe('write_pending');
    const [row] = await writeRows();
    expect(row!.status).toBe('unknown');
    const inRequest = reattempts().length;
    const gaveUpAt = now().getTime();
    expect(w.scheduler.next()! - gaveUpAt).toBeGreaterThanOrEqual(29_000);

    await w.drain();

    const background = reattempts().slice(inRequest);
    expect(background).toHaveLength(5);
    expect(new Set(reattempts().map((r) => r.idem))).toEqual(new Set([row!.id]));
    // 30 s, then 1, 2, 4 and 6 minutes (section 5.4).
    const gaps = background.map((r, i) => Math.round(((r.at - (i === 0 ? gaveUpAt : background[i - 1]!.at)) / 1000)));
    expect(gaps.map((g, i) => Math.abs(g - [30, 60, 120, 240, 360][i]!) <= 2)).toEqual([true, true, true, true, true]);
    // The final read-back straight after the last retry.
    expect(w.fake.requests.at(-1)).toMatchObject({ method: 'GET' });
    expect((await writeRows())[0]).toMatchObject({ status: 'needs_human', background_tries: 5 });
    expect(await c.conv()).toMatchObject({ state: 'needs_human', handoff_reason: 'write_failed' });
    expect((await botKeys(c)).at(-1)).toBe('handoff.customer');
    expect(bookings(c)).toHaveLength(0);
    expect(w.scheduler.next()).toBeNull();
   }, 30_000);

  it('R6: the TMS recovers after 3 minutes: one booking, "booked" is sent later, resolved', async () => {
    const c = await confirming();
    w.fake.failBefore(999);
    expect(await c.say('yes')).toEqual([render('write.noted', 'en')]);
    const t0 = now().getTime();
    for (;;) {
      const at = w.scheduler.next()!;
      if (at - t0 >= 3 * MIN) break;
      jump(at - now().getTime());
      await w.scheduler.runDue();
    }
    expect(bookings(c)).toHaveLength(0);
    w.fake.clearFaults();
    await w.drain();

    expect(bookings(c)).toHaveLength(1);
    expect((await writeRows())[0]).toMatchObject({ status: 'confirmed', confirmed_by: 'retry' });
    expect(await c.conv()).toMatchObject({ state: 'resolved', outcome: 'reattempt' });
    expect((await botKeys(c)).slice(-2)).toEqual(['write.noted', 'done.reattempt']);
    expect(c.tms().next_attempt).toMatchObject({ slot: 'morning' });
    expect(w.scheduler.next()).toBeNull();
  });

  it('R9: the app is killed after the booking was sent: after the restart, the same key and one booking', async () => {
    const c = await confirming();
    // Copy A sends the booking, the TMS saves it, and A dies before the answer arrives.
    const a = w.copy('app-a', {
      fetch: async (input, init) => {
        const res = await w.fake.fetch(input, init);
        return init?.method === 'POST' ? new Promise<Response>(() => {}) : res;
      },
    });
    void a.engine.handleCustomerMessage(c.conversationId, 'yes', { deadlineAt: now().getTime() + 5000 });
    await until(async () => reattempts().length === 1);
    expect((await writeRows())[0]!.status).toBe('sending');
    expect(bookings(c)).toHaveLength(1);

    // A is gone and its lease runs out. Copy B starts.
    await w.db`update shipment_locks set expires_at = now() - interval '1 second'`;
    jump(MIN);
    const b = w.copy('app-b');
    await b.scheduler.start();
    await b.drain();

    const [row] = await writeRows();
    expect(row).toMatchObject({ status: 'confirmed', confirmed_by: 'retry' });
    expect(reattempts().map((r) => r.idem)).toEqual([row!.id, row!.id]);
    expect(bookings(c)).toHaveLength(1);
    const restart = await w.db`select 1 from shipment_events where type = 'tms_write_retry' and data->>'reason' = 'restart'`;
    expect(restart).toHaveLength(1);
    expect(await c.conv()).toMatchObject({ state: 'resolved', outcome: 'reattempt' });
    expect((await botKeys(c)).at(-1)).toBe('done.reattempt');
  });

  it('picks up a "sending" row whose lease expired while the app keeps running, not only at start', async () => {
    const c = await confirming();
    // The response is lost and another holder takes the lease, so this copy cannot save its result.
    w.fake.loseResponse(1, 'reattempt');
    w.fake.onWrite = async (n) => {
      if (n === 1) await w.db`update shipment_locks set holder = 'someone-else', fence = fence + 1, expires_at = now() + interval '1 minute'`;
    };
    expect(await c.say('yes')).toEqual([render('write.noted', 'en')]);
    const [row] = await writeRows();
    expect(row!.status).toBe('sending');
    expect(w.scheduler.next()).not.toBeNull();

    // The other holder disappears.
    await w.db`update shipment_locks set expires_at = now() - interval '1 second'`;
    await w.drain();

    expect((await writeRows())[0]).toMatchObject({ status: 'confirmed', confirmed_by: 'retry' });
    expect(reattempts().map((r) => r.idem)).toEqual([row!.id, row!.id]);
    expect(bookings(c)).toHaveLength(1);
    expect(await w.db`select 1 from shipment_events where type = 'tms_write_retry' and data->>'reason' = 'restart'`).toHaveLength(1);
    expect(await c.conv()).toMatchObject({ state: 'resolved' });
    expect((await botKeys(c)).slice(-2)).toEqual(['write.noted', 'done.reattempt']);
  });

  it('20 chats at once on one key: every "noted" customer has exactly one booking minutes later and gets the message', async () => {
    const chats: Chat[] = [];
    for (let i = 0; i < 20; i++) chats.push(await confirming(2000));
    jump(61_000);
    w.fake.failBefore(12, 'reattempt');
    const replies = await Promise.all(chats.map((c) => c.say('yes')));
    const noted = chats.filter((_, i) => replies[i]![0] === render('write.noted', 'en'));
    expect(noted.length).toBeGreaterThan(0);

    await w.drain(20 * MIN);

    for (const c of chats) {
      expect(bookings(c)).toHaveLength(1);
      expect(await c.conv()).toMatchObject({ state: 'resolved', outcome: 'reattempt' });
      expect((await botKeys(c)).filter((k) => k === 'done.reattempt')).toHaveLength(1);
    }
    for (const c of noted) expect((await botKeys(c)).slice(-2)).toEqual(['write.noted', 'done.reattempt']);
    expect((await writeRows()).every((r) => r.status === 'confirmed')).toBe(true);
    expect(w.fake.maxInAnyMinute()).toBeLessThanOrEqual(28);
  }, 60_000);
});

describe('two app copies during a deploy', () => {
  it('send one reminder, not two', async () => {
    const c = await w.chat({ language: 'en' });
    const b = w.copy('app-b');
    await b.scheduler.start();
    jump(61 * MIN);
    await Promise.all([w.scheduler.runDue(), b.scheduler.runDue()]);

    expect((await botKeys(c)).filter((k) => k === 'reminder')).toHaveLength(1);
    expect(await timerRow(c)).toMatchObject({ next_action: 'handoff', reminder_count: 1 });
  });

  it('send each background write once at a time', async () => {
    const c = await confirming();
    w.fake.failBefore(999);
    expect(await c.say('yes')).toEqual([render('write.noted', 'en')]);
    const before = reattempts().length;
    const b = w.copy('app-b');
    await b.scheduler.start();
    w.fake.clearFaults();
    w.fake.hang(150, 1, 'reattempt');
    jump(31_000);
    await Promise.all([w.scheduler.runDue(), b.scheduler.runDue()]);
    await Promise.all([w.drain(), b.drain()]);

    expect(reattempts().length - before).toBe(1);
    expect(bookings(c)).toHaveLength(1);
    expect((await botKeys(c)).filter((k) => k === 'done.reattempt')).toHaveLength(1);
  });
});

describe('reminders and STOP (sections 3.4 and 3.6)', () => {
  it('S6: no reply for 60 minutes, then 60 more: exactly one reminder, then needs_human, no TMS change', async () => {
    const c = await w.chat({ language: 'en' });
    expect(w.timers.ms).toBeGreaterThan(59 * MIN);
    jump(60 * MIN);
    await w.scheduler.runDue();
    await w.scheduler.runDue();
    expect(await botKeys(c)).toEqual(['open.not_reachable', 'reminder']);
    expect(await c.conv()).toMatchObject({ state: 'reminded' });
    expect(await timerRow(c)).toMatchObject({ next_action: 'handoff', reminder_count: 1 });

    jump(60 * MIN);
    await w.scheduler.runDue();
    expect(await c.conv()).toMatchObject({ state: 'needs_human', handoff_reason: 'no_reply' });
    expect(await botKeys(c)).toEqual(['open.not_reachable', 'reminder']);
    expect(await timerRow(c)).toMatchObject({ next_action: null });
    expect(w.fake.requests.filter((r) => r.method === 'POST')).toEqual([]);
    expect(w.scheduler.next()).toBeNull();
  });

  it('a customer who goes silent while confirming gets the one reminder with the open confirmation', async () => {
    const c = await confirming();
    const proposal = (await c.proposal())!;
    jump(61 * MIN);
    await w.scheduler.runDue();
    const [last] = await w.db<{ body: string }>`select body from messages where conversation_id = ${c.conversationId} order by seq desc limit 1`;
    expect(last!.body).toContain(proposal.confirm_text);
    expect((await c.conv()).state).toBe('confirming');
  });

  it('S3: STOP, then the reminder time passes, then ops tries to write: no message, and the write is refused', async () => {
    const c = await w.chat({ language: 'en' });
    await c.say('STOP');
    jump(61 * MIN);
    await w.scheduler.runDue();
    jump(61 * MIN);
    await w.scheduler.runDue();
    expect(await botKeys(c)).toEqual(['open.not_reachable', 'stop.done']);

    const proposalId = await q.insertProposal(w.db, {
      conversationId: c.conversationId, origin: 'human', confirmText: 'Book tomorrow morning',
      actions: [{ kind: 'reattempt', body: { date: '2026-12-24', slot: 'morning', note: 'Booked by ops' } }],
    });
    const [msg] = await w.db<{ id: string }>`select id::text as id from messages where conversation_id = ${c.conversationId} order by seq desc limit 1`;
    expect(await w.writes.acceptYes({ conversationId: c.conversationId, proposalId, messageId: msg!.id })).toEqual({ verdict: 'opted_out' });
    expect((await writeRows()).map((r) => r.kind)).toEqual(['opt_out']);
    expect(reattempts()).toEqual([]);
  });

  it('after STOP, no reminder and no late "booked" message goes out', async () => {
    const c = await confirming();
    // The TMS saves the booking but the answer is lost, and the read-back fails too.
    w.fake.loseResponse(99, 'reattempt');
    w.fake.failBefore(99, 'read');
    expect(await c.say('yes')).toEqual([render('write.noted', 'en')]);
    w.fake.clearFaults();
    expect(await c.say('STOP')).toEqual([render('stop.done', 'en')]);

    await w.drain(3 * 60 * MIN);

    expect((await writeRows()).find((r) => r.kind === 'reattempt')).toMatchObject({ status: 'confirmed' });
    expect(bookings(c)).toHaveLength(1);
    expect((await botKeys(c)).at(-1)).toBe('stop.done');
    expect((await c.conv()).state).toBe('opted_out');
    expect(w.scheduler.next()).toBeNull();
  });
});

describe('after a restart (W1 to W3)', () => {
  it('W1: a write is unknown, the app stops for 20 minutes, the TMS had saved it: one read-back, confirmed, "booked"', async () => {
    const c = await confirming();
    w.fake.loseResponse(99, 'reattempt');
    w.fake.failBefore(99, 'read');
    expect(await c.say('yes')).toEqual([render('write.noted', 'en')]);
    w.fake.clearFaults();
    const posts = reattempts().length;
    const requests = w.fake.requests.length;

    jump(20 * MIN);
    const b = w.copy('app-b');
    await b.scheduler.start();

    expect(w.fake.requests.slice(requests).map((r) => r.method)).toEqual(['GET']);
    expect(reattempts()).toHaveLength(posts);
    expect((await writeRows())[0]).toMatchObject({ status: 'confirmed', confirmed_by: 'readback' });
    expect(await c.conv()).toMatchObject({ state: 'resolved' });
    expect((await botKeys(c)).at(-1)).toBe('done.reattempt');
    expect(bookings(c)).toHaveLength(1);
  });

  it('W2: same, but the TMS had not saved it: one read-back, needs_human, no second send', async () => {
    const c = await confirming();
    w.fake.failBefore(999);
    expect(await c.say('yes')).toEqual([render('write.noted', 'en')]);
    w.fake.clearFaults();
    const posts = reattempts().length;
    const requests = w.fake.requests.length;

    jump(20 * MIN);
    const b = w.copy('app-b');
    await b.scheduler.start();

    expect(w.fake.requests.slice(requests).map((r) => r.method)).toEqual(['GET']);
    expect(reattempts()).toHaveLength(posts);
    expect((await writeRows())[0]).toMatchObject({ status: 'needs_human' });
    expect(await c.conv()).toMatchObject({ state: 'needs_human', handoff_reason: 'write_failed' });
    expect(bookings(c)).toHaveLength(0);
  });

  it('W3: the reminder and the hand-off both fall due while the app is stopped: one reminder on start, hand-off 60 minutes later', async () => {
    const c = await w.chat({ language: 'en' });
    jump(130 * MIN);
    const b = w.copy('app-b');
    await b.scheduler.start();

    expect(await botKeys(c)).toEqual(['open.not_reachable', 'reminder']);
    expect(await c.conv()).toMatchObject({ state: 'reminded' });
    const t = await timerRow(c);
    expect(t.next_action).toBe('handoff');
    expect(Math.round((t.next_action_at!.getTime() - now().getTime()) / MIN)).toBe(60);
    expect(Math.round(b.timers.ms! / MIN)).toBe(60);
  });
});

describe('an opt-out is never given up', () => {
  const HOUR = 60 * MIN;
  const optOuts = () => w.fake.writesTo('opt-out');
  const optOutRow = async () => (await w.db<{ id: string; status: string; confirmed_by: string | null; next_attempt_at: Date | null }>`
    select id, status, confirmed_by, next_attempt_at from tms_writes where kind = 'opt_out'`)[0]!;
  const problems = async () => (await q.problemWrites(w.db, { statuses: 'needs_human,unknown,rejected', limit: 50, offset: 0 })).map((p) => [p.kind, p.status]);

  // Every call to the TMS fails until `ms` from now. Runs what falls due before that.
  async function downFor(ms: number, app: Pick<typeof w, 'scheduler'> = w): Promise<void> {
    const end = now().getTime() + ms;
    for (let at = app.scheduler.next(); at !== null && at < end; at = app.scheduler.next()) {
      jump(Math.max(0, at - now().getTime()));
      await app.scheduler.runDue();
    }
    jump(end - now().getTime());
  }

  it('the TMS is down for 3 hours, then works: the opt-out arrives with its first key, and no booking is sent by itself', async () => {
    const stopped = await confirming();
    const other = await confirming();
    w.fake.failBefore(9999);
    expect(await stopped.say('yes')).toEqual([render('write.noted', 'en')]);
    expect(await other.say('yes')).toEqual([render('write.noted', 'en')]);
    expect(await stopped.say('STOP')).toEqual([render('stop.done', 'en')]);
    const start = now().getTime();

    await downFor(3 * HOUR);

    // About 14 minutes of retries as for every write, then once at every full hour: 11:00, 12:00 and 13:00 in India.
    const late = optOuts().filter((r) => r.at - start > 20 * MIN);
    expect(late.map((r) => new Date(r.at).toISOString().slice(11, 16))).toEqual(['05:30', '06:30', '07:30']);
    expect(await problems()).toEqual([['reattempt', 'needs_human'], ['reattempt', 'needs_human'], ['opt_out', 'unknown']]);
    expect((await optOutRow()).next_attempt_at!.getTime() - now().getTime()).toBeLessThanOrEqual(HOUR);
    const asked = reattempts().length;

    w.fake.clearFaults();
    await w.drain(2 * HOUR);

    expect(stopped.tms().opted_out).toBe(true);
    expect(await optOutRow()).toMatchObject({ status: 'confirmed', confirmed_by: 'retry' });
    expect(new Set(optOuts().map((r) => r.idem))).toEqual(new Set([(await optOutRow()).id]));
    expect(await problems()).toEqual([['reattempt', 'needs_human'], ['reattempt', 'needs_human']]);
    expect(reattempts()).toHaveLength(asked);
    expect([...bookings(stopped), ...bookings(other)]).toEqual([]);
    expect(other.tms().opted_out).toBe(false);
    expect((await botKeys(stopped)).at(-1)).toBe('stop.done');
    expect(w.scheduler.next()).toBeNull();
  }, 60_000);

  it('goes on after a restart, at its own hour and with the same key; the booking is only read back', async () => {
    const c = await confirming();
    // As on 26 December: every write gets a 500 while reads work.
    w.fake.failBefore(9999, 'reattempt');
    w.fake.failBefore(9999, 'opt-out');
    await c.say('yes');
    await c.say('STOP');
    await downFor(HOUR);
    const due = (await optOutRow()).next_attempt_at!.getTime();
    const [tries, asked] = [optOuts().length, reattempts().length];

    const b = w.copy('app-b');
    await b.scheduler.start();
    expect(optOuts()).toHaveLength(tries);
    expect(b.scheduler.next()).toBe(due);
    await downFor(2 * HOUR, b);
    expect(optOuts()).toHaveLength(tries + 2);

    // Stopped for a day: the overdue try runs at the start.
    w.fake.clearFaults();
    jump(24 * HOUR);
    await w.copy('app-c').scheduler.start();
    expect(c.tms().opted_out).toBe(true);
    expect(await optOutRow()).toMatchObject({ status: 'confirmed' });
    expect(new Set(optOuts().map((r) => r.idem)).size).toBe(1);
    expect(reattempts()).toHaveLength(asked);
    expect(bookings(c)).toEqual([]);
  }, 60_000);

  it('the same when the TMS refuses the connection: it counts as a try, and shows as a problem', async () => {
    const c = await w.chat({ language: 'en' });
    w.fake.refuse(9999);
    await c.say('STOP');
    await downFor(3 * HOUR);
    expect(await problems()).toEqual([['opt_out', 'unknown']]);
    expect(optOuts().length).toBeLessThan(15);
    w.fake.clearFaults();
    await w.drain(2 * HOUR);
    expect(c.tms().opted_out).toBe(true);
  }, 60_000);

  it('one that an older version gave up is tried again at the next start; one the TMS refused is left to a person', async () => {
    const [gaveUp, refused] = [await w.chat({ language: 'en' }), await w.chat({ language: 'en' })];
    w.fake.failBefore(9999);
    await gaveUp.say('STOP');
    await refused.say('STOP');
    await w.db`update tms_writes set status = 'needs_human', next_attempt_at = null, finished_at = now(), background_tries = 5,
      last_http = case when shipment_id = ${gaveUp.shipmentId} then 500 else 404 end`;
    w.fake.clearFaults();
    const b = w.copy('app-b');
    await b.scheduler.start();
    await b.drain();
    expect([gaveUp.tms().opted_out, refused.tms().opted_out]).toEqual([true, false]);
    expect(await problems()).toEqual([['opt_out', 'needs_human']]);
  });
});

describe('Neon can sleep (rule 9)', () => {
  it('does not query the database while nothing is due', async () => {
    const counted = counting(w.db);
    const app = w.copy('app-b', { db: counted.db });
    await app.scheduler.start();
    expect(app.timers.ms).toBeNull();
    const afterStart = counted.count();
    jump(3 * 60 * MIN);
    await app.scheduler.runDue();
    await sleep(50);
    expect(counted.count()).toBe(afterStart);
  });

  it('sleeps until the one due item, with no query before it', async () => {
    await w.chat({ language: 'en' });
    const counted = counting(w.db);
    const timers = manualTimers();
    const s = createScheduler({ db: counted.db, timers, reloadAfterMs: 0 });
    s.connect({ engine: w.engine, writes: w.writes });
    await s.start();
    expect(Math.round(timers.ms! / MIN)).toBe(60);
    const afterStart = counted.count();
    jump(59 * MIN);
    await s.runDue();
    expect(counted.count()).toBe(afterStart);
  });
});
