// Section 15.4: R7, R11 and R12. The whole app through the test hooks, with its real limits, timeouts
// and retry waits, on the test's clock. The checks look at the fake TMS request log and its shipments.
import { describe, expect, it } from 'vitest';
import { render } from '../../src/chat/templates.ts';
import { KEY_A, KEY_B, type TimedChat, useTimedApp } from '../timed-app.ts';

const app = useTimedApp();
const SEC = 1000;
const MIN = 60 * SEC;
const callsOf = (key: string) => app().fake.requests.filter((r) => r.key === key);
const noted = render('write.noted', 'en');

// Chats that wait for a "yes" to a booking for tomorrow morning, with an empty limit window.
async function confirming(key: string, n: number): Promise<TimedChat[]> {
  const chats: TimedChat[] = [];
  for (let i = 0; i < n; i++) {
    if (i > 0 && i % 25 === 0) await app().pass(62 * SEC);
    const c = await app().chat(key);
    expect(await c.ask('tomorrow morning')).toEqual([expect.stringContaining('Reply YES')]);
    chats.push(c);
  }
  await app().pass(62 * SEC);
  return chats;
}

async function expectBookedOnce(c: TimedChat): Promise<void> {
  expect(c.booked()).toHaveLength(1);
  expect(c.tms().next_attempt).toEqual({ date: '2026-12-24', slot: 'morning' });
  expect(await c.writes()).toMatchObject([{ kind: 'reattempt', status: 'confirmed' }]);
  expect((await c.bot()).filter((k) => k === 'done.reattempt')).toHaveLength(1);
}

describe('R7: a 429 in the middle of a chat', () => {
  it('no call on that key for 20 s, from any chat, then one booking', async () => {
    const [c, other] = await confirming(KEY_A, 2);
    const from = callsOf(KEY_A).length;
    app().fake.rateLimit(20);
    // The other customer says yes 3 s into the pause.
    const [reply, second] = await app().done(Promise.all([c!.say('yes'), app().pass(3 * SEC).then(() => other!.say('yes'))]));

    const calls = callsOf(KEY_A).slice(from);
    expect(calls[0]!.status).toBe(429);
    expect(calls).toHaveLength(3);
    for (const later of calls.slice(1)) expect(later.at - calls[0]!.at).toBeGreaterThanOrEqual(20 * SEC);
    expect(calls[1]!.at - calls[0]!.at).toBeLessThan(22 * SEC);
    for (const r of [reply, second]) expect(r).toEqual([expect.stringMatching(/^Done\. Delivery is booked for/)]);
    for (const chat of [c!, other!]) await expectBookedOnce(chat);
    // The refused try and the one that booked carry the same key, and only the second counts.
    const mine = c!.calls().filter((r) => r.method === 'POST');
    expect(new Set(mine.map((r) => r.idem))).toEqual(new Set([(await c!.writes())[0]!.id]));
    expect((await c!.writes())[0]!.attempts).toBe(1);
  });

  it('a pause longer than the request: "noted" first, still no call during it, then one booking and the message', async () => {
    const [c] = await confirming(KEY_A, 1);
    const from = callsOf(KEY_A).length;
    app().fake.rateLimit(90);
    expect(await c!.ask('yes')).toEqual([noted]);
    await app().pass(5 * MIN);

    const calls = callsOf(KEY_A).slice(from);
    expect(calls.map((r) => r.status)).toEqual([429, 200]);
    expect(calls[1]!.at - calls[0]!.at).toBeGreaterThanOrEqual(90 * SEC);
    await expectBookedOnce(c!);
    expect((await c!.bot()).slice(-2)).toEqual(['write.noted', 'done.reattempt']);
  });
});

describe('R11: 40 chats at once on one key', () => {
  it('never more than 30 calls in 60 s, and every booking is made once in the end', async () => {
    const chats = await confirming(KEY_A, 40);
    const from = callsOf(KEY_A).length;
    const replies = await app().done(Promise.all(chats.map((c) => c.say('yes'))));
    // 28 fit in the window; the other customers hear "noted".
    expect(replies.filter((r) => /^Done\./.test(r[0]!))).toHaveLength(28);
    expect(replies.filter((r) => r[0] === noted)).toHaveLength(12);

    await app().pass(20 * MIN);
    for (const c of chats) await expectBookedOnce(c);
    expect(callsOf(KEY_A).length - from).toBe(40);
    expect(app().fake.maxInAnyMinute(KEY_A)).toBeLessThanOrEqual(28);
    expect(await app().db`select 1 from tms_writes where status <> 'confirmed'`).toHaveLength(0);
  }, 60_000);

  it('40 whole chats that start in the same second: a start the limit cannot fit in 55 s is a clean 502, and every accepted "yes" is booked', async () => {
    const ndrs = Array.from({ length: 40 }, () => app().fake.addNdr(KEY_A, { language: 'en', city: 'Pune' }));
    const status: number[] = [];
    let wasNoted = 0;
    await app().done(Promise.all(ndrs.map(async (ndr) => {
      const started = await app().post('', { awb: ndr.awb, tms_api_key: KEY_A });
      status.push(started.statusCode);
      if (started.statusCode !== 200) return expect(started.json().error.code).toBe('tms_unavailable');
      const say = async (text: string) => (await app().post(`/${started.json().conversation_id}/messages`, { text })).json().messages[0].text;
      await say('tomorrow morning');
      if ((await say('yes')) === noted) wasNoted++;
    })));
    await app().pass(20 * MIN);

    // 28 lookups use up the window; the other 12 cannot be sent before their 55 s are over.
    expect([status.filter((s) => s === 200).length, status.filter((s) => s === 502).length]).toEqual([28, 12]);
    expect(wasNoted).toBe(28);
    const booked = ndrs.map((n) => app().fake.shipment(KEY_A, n.awb)!.timeline.filter((e) => e.event === 'REATTEMPT_SCHEDULED').length);
    expect(booked.filter((n) => n === 1)).toHaveLength(28);
    expect(Math.max(...booked)).toBe(1);
    expect(await app().db`select 1 from tms_writes where status <> 'confirmed'`).toHaveLength(0);
    expect(app().fake.maxInAnyMinute(KEY_A)).toBeLessThanOrEqual(28);
  }, 60_000);

  it('40 "yes" at once while the TMS loses answers and fails: one key per booking, nothing booked twice', async () => {
    const chats = await confirming(KEY_A, 40);
    app().fake.loseResponse(6, 'reattempt');
    app().fake.loseWith500(6, 'reattempt');
    app().fake.failBefore(12, 'reattempt');
    await app().done(Promise.all(chats.map((c) => c.say('yes'))));
    await app().pass(40 * MIN);

    for (const c of chats) {
      await expectBookedOnce(c);
      const [write] = await c.writes();
      expect(new Set(c.calls().filter((r) => r.method === 'POST').map((r) => r.idem))).toEqual(new Set([write!.id]));
    }
    expect(app().fake.maxInAnyMinute(KEY_A)).toBeLessThanOrEqual(28);
  }, 60_000);
});

describe('R12: two keys at once', () => {
  it('each has its own 28 calls in the same second; the 29th of each waits for its own window', async () => {
    const a = await confirming(KEY_A, 30);
    const b = await confirming(KEY_B, 30);
    const [fromA, fromB, start] = [callsOf(KEY_A).length, callsOf(KEY_B).length, Date.now()];
    await app().done(Promise.all([...a, ...b].map((c) => c.say('yes'))));
    await app().pass(10 * MIN);

    for (const [key, from] of [[KEY_A, fromA], [KEY_B, fromB]] as const) {
      const at = callsOf(key).slice(from).map((r) => r.at - start);
      expect(at.filter((t) => t < SEC)).toHaveLength(28);
      expect(at.filter((t) => t >= SEC && t < 61 * SEC)).toHaveLength(0);
      expect(at).toHaveLength(30);
    }
    for (const c of [...a, ...b]) await expectBookedOnce(c);
  }, 60_000);

  it('one key is paused by a 429: the other answers at once', async () => {
    const [a] = await confirming(KEY_A, 1);
    const [b] = await confirming(KEY_B, 1);
    app().fake.rateLimit(50);
    const slow = a!.say('yes');
    await app().pass(SEC);
    const t = Date.now();
    expect(await b!.ask('yes')).toEqual([expect.stringMatching(/^Done\./)]);
    expect(Date.now() - t).toBeLessThan(SEC);
    await app().done(slow);
    await app().pass(5 * MIN);
    for (const c of [a!, b!]) await expectBookedOnce(c);
  });

  it('background retries: a paused key does not hold up the retry of the other key, nor a reminder', async () => {
    const a = await confirming(KEY_A, 3);
    const silent = await app().chat(KEY_B);
    const [b] = await confirming(KEY_B, 1);
    // Every booking of both keys is left open. Key A's come first, so its retries are due first.
    app().fake.failBefore(999, 'reattempt');
    expect(await app().done(Promise.all([...a.map((c) => c.say('yes')), app().pass(5 * SEC).then(() => b!.say('yes'))]))).toEqual(Array(4).fill([noted]));
    app().fake.clearFaults();
    app().services.hooks.tenants.forKey(KEY_A).limiter.pause(10 * MIN);
    const from = Date.now();
    const before = callsOf(KEY_B).length;
    await app().pass(2 * MIN);

    // The first background retry is 30 s after the request gave up.
    const retry = callsOf(KEY_B)[before];
    expect(retry).toBeDefined();
    expect(retry!.at - from).toBeLessThanOrEqual(31 * SEC);
    await expectBookedOnce(b!);
    for (const c of a) expect(c.booked()).toHaveLength(0);

    await app().pass(30 * MIN);
    for (const c of a) await expectBookedOnce(c);
    expect(silent.booked()).toHaveLength(0);
  }, 60_000);
});
