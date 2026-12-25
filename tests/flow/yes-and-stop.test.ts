// Section 15.4 and 15.5 as a customer sees them: R1 to R4, R8, R13, R16 to R18, R20 to R22, S4, S5, S14
// and S15. The whole app through the test hooks, with its real waits, on the test's clock.
// Every case checks what the fake TMS holds, and then the reply.
import { describe, expect, it } from 'vitest';
import { render } from '../../src/chat/templates.ts';
import { KEY_A, KEY_B, SHARED_PHONE, type TimedChat, useTimedApp } from '../timed-app.ts';

const app = useTimedApp();
const SEC = 1000;
const MIN = 60 * SEC;
const TOMORROW = { date: '2026-12-24', slot: 'morning' };
const BOOKED = 'Done. Delivery is booked for tomorrow, Thu 24 Dec, morning.';
const noted = render('write.noted', 'en');
const stopDone = render('stop.done', 'en');
const posts = (c: TimedChat) => c.calls().filter((r) => r.method === 'POST');
const kindOf = (r: { path: string }) => r.path.split('/').at(-1);

async function confirming(key = KEY_A, o: Parameters<ReturnType<typeof app>['chat']>[1] = {}): Promise<TimedChat> {
  const c = await app().chat(key, o);
  expect(await c.ask('tomorrow morning')).toEqual([expect.stringContaining('Reply YES')]);
  return c;
}

// The Indian time today, as a wait from now.
const until = (iso: string) => app().pass(Date.parse(iso) - Date.now());

describe('a lost answer (R1 to R4): what the TMS holds, and what the customer reads', () => {
  it('R1: the answer to the booking is lost once: one booking, two requests with one key, "booked"', async () => {
    const c = await confirming();
    app().fake.loseResponse(1, 'reattempt');
    expect(await c.ask('yes')).toEqual([BOOKED]);
    expect(c.booked()).toHaveLength(1);
    expect(c.tms().next_attempt).toEqual(TOMORROW);
    const [write] = await c.writes();
    expect(posts(c).map((r) => r.idem)).toEqual([write!.id, write!.id]);
  });

  it('R2: 500 after the address was saved: one address change, same key, "updated"', async () => {
    const c = await app().chat(KEY_A, { reason: 'ADDRESS_ISSUE', city: 'Bengaluru' });
    await c.ask('Flat 9B, Rose Villa Apartments, 4th Cross, opp City Hospital, 560034');
    app().fake.loseWith500(1, 'address');
    expect(await c.ask('yes')).toEqual([render('done.address', 'en')]);
    expect(c.tms().timeline.filter((e) => e.event === 'ADDRESS_UPDATED')).toHaveLength(1);
    expect(c.tms().address).toMatchObject({ line1: 'Flat 9B, Rose Villa Apartments, 4th Cross', landmark: 'City Hospital', pincode: '560034' });
    const [write] = await c.writes();
    expect(posts(c).map((r) => r.idem)).toEqual([write!.id, write!.id]);
  });

  it('R3: three 500s before anything was saved: one booking, "booked"', async () => {
    const c = await confirming();
    app().fake.failBefore(3, 'reattempt');
    expect(await c.ask('yes')).toEqual([BOOKED]);
    expect(c.booked()).toHaveLength(1);
    expect(posts(c).map((r) => r.idem)).toEqual(Array(4).fill((await c.writes())[0]!.id));
  });

  it('R4: every answer to a write is lost and reads work: the read-back confirms it, "booked"', async () => {
    const c = await confirming();
    app().fake.loseResponse(99, 'reattempt');
    expect(await c.ask('yes')).toEqual([BOOKED]);
    expect(c.booked()).toHaveLength(1);
    expect(await c.writes()).toMatchObject([{ status: 'confirmed', confirmed_by: 'readback' }]);
    expect(c.calls().at(-1)).toMatchObject({ method: 'GET', status: 200 });
  });
});

describe('R8: "yes" three times, two of them at the same moment', () => {
  it('one write row, one request, one booking', async () => {
    const c = await confirming();
    app().fake.hang(2 * SEC, 1, 'reattempt');
    const replies = await app().done(Promise.all([c.say('yes'), c.say('yes')]));
    replies.push(await c.ask('yes'));
    expect(replies).toEqual([[BOOKED], [BOOKED], [BOOKED]]);
    expect(await c.writes()).toHaveLength(1);
    expect(posts(c)).toHaveLength(1);
    expect(c.booked()).toHaveLength(1);
  });
});

describe('R13: the TMS saves the booking 40 s late, and the customer changes their mind', () => {
  it('no second automatic write, whatever the customer says next; a person gets it, with the new wish', async () => {
    const c = await confirming();
    app().fake.late(40 * SEC, 99, 'reattempt');
    expect(await c.ask('yes')).toEqual([noted]);
    // Nothing is in the TMS yet when the customer changes their mind.
    expect(c.booked()).toHaveLength(0);
    expect(await c.ask('no wait, day after tomorrow evening please')).toEqual([render('handoff.customer', 'en')]);
    expect(await c.ask('yes')).toEqual([]);
    app().fake.clearFaults();
    await app().pass(30 * MIN);

    // The late booking lands, once, under the one key of the first "yes".
    expect(c.booked()).toHaveLength(1);
    expect(c.tms().next_attempt).toEqual(TOMORROW);
    const writes = await c.writes();
    expect(writes).toMatchObject([{ kind: 'reattempt', status: 'confirmed' }]);
    expect(new Set(posts(c).map((r) => r.idem))).toEqual(new Set([writes[0]!.id]));
    const conv = await c.conv();
    expect(conv).toMatchObject({ state: 'needs_human', handoff_reason: 'change_after_booking' });
    // Section 5.6: the new request is saved in the draft, so the person sees it.
    expect(conv.draft).toMatchObject({ goals: ['reattempt'], date: '2026-12-25', slot: 'evening' });
    expect((await c.bot()).slice(-2)).toEqual(['write.noted', 'handoff.customer']);
  });
});

describe('R16: a "yes" that comes too late for the day it is for', () => {
  // A confirmation for today evening, still open at the given time.
  async function todayEvening(): Promise<TimedChat> {
    await until('2026-12-23T15:50:00+05:30');
    const c = await app().chat(KEY_A);
    // No reminder or hand-off in between.
    await app().db`update brands set remind_after_min = 1000`;
    expect(await c.ask('today evening')).toEqual(['Shall I book delivery for today, Wed 23 Dec, evening? Reply YES to confirm.']);
    return c;
  }

  it.each([['answers at once', 0], ['answers after 3 s', 3 * SEC], ['answers after 7 s, past our timeout', 7 * SEC]])(
    'at 23:59:58, and the TMS %s: nothing booked for the past day, a new offer, and its "yes" books that',
    async (_name, ms) => {
      const c = await todayEvening();
      await until('2026-12-23T23:59:58+05:30');
      if (ms) app().fake.hang(ms, 1, 'reattempt');
      const reply = await c.ask('yes');
      expect(c.booked()).toHaveLength(0);
      expect(c.tms().status).toBe('NDR');
      expect(reply).toEqual([render('confirm.slot_passed', 'en', { day: 'tomorrow, Thu 24 Dec', slot: 'morning' })]);
      expect((await c.conv()).state).toBe('confirming');

      app().fake.clearFaults();
      await until('2026-12-24T00:05:00+05:30');
      expect(await c.ask('yes')).toEqual(['Done. Delivery is booked for today, Thu 24 Dec, morning.']);
      expect(c.tms().next_attempt).toEqual({ date: '2026-12-24', slot: 'morning' });
      expect(c.booked()).toHaveLength(1);
    },
  );

  it('the slot closes while the call waits for its turn: it is not sent', async () => {
    const c = await todayEvening();
    await until('2026-12-23T15:59:50+05:30');
    app().services.hooks.tenants.forKey(KEY_A).limiter.pause(20 * SEC);
    expect(await c.ask('yes')).toEqual([render('confirm.slot_passed', 'en', { day: 'tomorrow, Thu 24 Dec', slot: 'morning' })]);
    expect(posts(c)).toEqual([]);
    expect(await c.writes()).toMatchObject([{ status: 'rejected', attempts: 0 }]);
  });

  it('a booking that may already be in the TMS is still retried with its key after the slot closed', async () => {
    const c = await todayEvening();
    await until('2026-12-23T15:59:58+05:30');
    app().fake.loseResponse(1, 'reattempt');
    expect(await c.ask('yes')).toEqual(['Done. Delivery is booked for today, Wed 23 Dec, evening.']);
    expect(posts(c).at(-1)!.at).toBeGreaterThan(posts(c)[0]!.at);
    expect(c.booked()).toHaveLength(1);
    expect(new Set(posts(c).map((r) => r.idem)).size).toBe(1);
  });
});

describe('R17: the address is saved, then the re-attempt is not', () => {
  const ADDRESS = { line1: 'Door 12, 2nd Main Road', landmark: 'Metro station', pincode: '560038' };
  const addressLine = 'Address: Door 12, 2nd Main Road, near Metro station, Bengaluru 560038';

  it('the TMS refuses the date: the address stays, nothing is booked, the reply lists only the address and offers a new day', async () => {
    const c = await app().chat(KEY_A, { reason: 'ADDRESS_ISSUE', city: 'Bengaluru' });
    await c.ask('Door 12, 2nd Main Road, near Metro station, 560038. Come Friday morning');
    app().fake.reject('reattempt', 'BAD_DATE');
    const [reply] = await c.ask('yes');

    expect(c.tms().address).toMatchObject(ADDRESS);
    expect(c.tms().next_attempt).toBeNull();
    expect(c.booked()).toHaveLength(0);
    expect((await c.writes()).map((w) => [w.kind, w.status])).toEqual([['address', 'confirmed'], ['reattempt', 'rejected']]);
    expect(reply).toBe(`Done.\n${addressLine}\n${render('confirm.too_far', 'en', { day: 'Sat 26 Dec', slot: 'morning' })}`);
    expect(reply).not.toMatch(/booked|Fri 25 Dec/);

    await c.ask('yes');
    expect(c.tms().next_attempt).toEqual({ date: '2026-12-26', slot: 'morning' });
    expect(c.tms().timeline.filter((e) => e.event === 'ADDRESS_UPDATED')).toHaveLength(1);
  });

  it('the slot closes while the address is being saved: the address stays, the booking is not sent, a new offer', async () => {
    await until('2026-12-23T15:50:00+05:30');
    const c = await app().chat(KEY_A, { reason: 'ADDRESS_ISSUE', city: 'Bengaluru' });
    await c.ask('Door 12, 2nd Main Road, near Metro station, 560038. Today evening');
    await until('2026-12-23T15:59:58+05:30');
    app().fake.hang(4 * SEC, 1, 'address');
    expect(await c.ask('yes')).toEqual([
      `Done.\n${addressLine}\n${render('confirm.slot_passed', 'en', { day: 'tomorrow, Thu 24 Dec', slot: 'morning' })}`,
    ]);
    expect(c.tms().address).toMatchObject(ADDRESS);
    expect(posts(c).map(kindOf)).toEqual(['address']);
  });
});

describe('R18: 409 OPTED_OUT on the first try, in a chat', () => {
  it('rejected, the opt-out is saved on our side, and no message goes out, now or later', async () => {
    const c = await confirming();
    app().fake.optOut(KEY_A, c.awb);
    expect(await c.ask('yes')).toEqual([]);
    expect(c.booked()).toHaveLength(0);
    expect(await c.writes()).toMatchObject([{ kind: 'reattempt', status: 'rejected' }]);
    expect(await app().db`select 1 from opt_outs`).toHaveLength(1);
    expect((await c.conv()).state).toBe('opted_out');
    const sent = await c.bot();
    expect(await c.ask('hello?')).toEqual([]);
    await app().pass(3 * 60 * MIN);
    expect(await c.bot()).toEqual(sent);
  });
});

describe('R20: morning, evening, morning again, each with a "yes"', () => {
  it('three writes with three keys, and the TMS holds one booking, for the morning', async () => {
    const c = await confirming();
    await c.ask('yes');
    for (const wish of ['make it evening', 'no, morning is better']) {
      expect(await c.ask(wish)).toEqual([expect.stringContaining('Reply YES')]);
      await c.ask('yes');
    }
    expect((await c.writes()).map((w) => w.status)).toEqual(['confirmed', 'confirmed', 'confirmed']);
    expect(new Set(posts(c).map((r) => r.idem)).size).toBe(3);
    expect(c.tms().next_attempt).toEqual(TOMORROW);
    expect(c.tms().status).toBe('REATTEMPT_SCHEDULED');
  });
});

describe('R21: a return is confirmed, then "send it tomorrow morning"', () => {
  async function returned(): Promise<TimedChat> {
    const c = await app().chat(KEY_A, { reason: 'CUSTOMER_REFUSED' });
    await c.ask("I don't want it, return it");
    expect(await c.ask('yes')).toEqual([render('done.rto', 'en')]);
    expect(c.tms().status).toBe('RTO_CONFIRMED');
    return c;
  }

  it('after 5 minutes: nothing changes before a new "yes", then a re-attempt', async () => {
    const c = await returned();
    await app().pass(5 * MIN);
    expect(await c.ask('send it tomorrow morning')).toEqual([expect.stringContaining('Reply YES')]);
    expect(c.tms().status).toBe('RTO_CONFIRMED');
    expect(await c.ask('yes')).toEqual([BOOKED]);
    expect(c.tms()).toMatchObject({ status: 'REATTEMPT_SCHEDULED', next_attempt: TOMORROW });
  });

  it('after 40 minutes: a person, and the TMS still holds the return', async () => {
    const c = await returned();
    await app().pass(40 * MIN);
    await c.ask('send it tomorrow morning');
    await c.ask('yes');
    expect(await c.conv()).toMatchObject({ state: 'needs_human', handoff_reason: 'change_after_booking' });
    await app().pass(30 * MIN);
    expect(c.tms().status).toBe('RTO_CONFIRMED');
    expect(c.booked()).toHaveLength(0);
    expect((await c.bot()).at(-1)).toBe('handoff.customer');
  });
});

describe('R22: a booking is still unclear when STOP arrives', () => {
  async function unclear(): Promise<TimedChat> {
    const c = await confirming();
    app().fake.failBefore(999);
    expect(await c.ask('yes')).toEqual([noted]);
    return c;
  }

  it('one last try with the same key, then the opt-out; one STOP confirmation; nothing after', async () => {
    const c = await unclear();
    app().fake.clearFaults();
    const before = posts(c).length;
    expect(await c.ask('STOP')).toEqual([stopDone]);

    const [write] = await c.writes();
    expect(posts(c).slice(before).map((r) => [kindOf(r), r.status])).toEqual([['reattempt', 200], ['opt-out', 200]]);
    expect(posts(c)[before]!.idem).toBe(write!.id);
    expect(c.booked()).toHaveLength(1);
    expect(c.tms().opted_out).toBe(true);
    expect(write).toMatchObject({ kind: 'reattempt', status: 'confirmed' });

    await app().pass(3 * 60 * MIN);
    expect((await c.bot()).filter((k) => k === 'stop.done')).toHaveLength(1);
    expect((await c.bot()).at(-1)).toBe('stop.done');
    expect(c.booked()).toHaveLength(1);
  });

  it('the last try gets no answer: the opt-out still goes out within 10 s, and nothing is booked or sent later', async () => {
    const c = await unclear();
    app().fake.clearFaults();
    app().fake.hang(60 * SEC, 2);
    await app().pass(SEC);
    const before = posts(c).length;
    const from = Date.now();
    expect(await c.ask('STOP')).toEqual([stopDone]);
    const after = posts(c).slice(before);
    expect(after.map(kindOf)).toEqual(['reattempt', 'opt-out']);
    expect(after[1]!.at - from).toBeLessThanOrEqual(10 * SEC);
    expect(c.tms().opted_out).toBe(true);

    await app().pass(3 * 60 * MIN);
    expect(new Set(posts(c).filter((r) => kindOf(r) === 'reattempt').map((r) => r.idem)).size).toBe(1);
    expect(c.booked()).toHaveLength(0);
    expect((await c.writes()).find((w) => w.kind === 'reattempt')!.status).toBe('needs_human');
    expect((await c.bot()).at(-1)).toBe('stop.done');
  });
});

describe('S4: STOP while the booking is being written', () => {
  it('the booking finishes; one STOP confirmation; nothing after', async () => {
    const c = await confirming();
    app().fake.hang(3 * SEC, 1, 'reattempt');
    const yes = c.say('yes');
    const stop = app().pass(SEC).then(() => c.say('STOP'));
    expect(await app().done(Promise.all([yes, stop]))).toEqual([[BOOKED], [stopDone]]);
    expect(posts(c).map(kindOf)).toEqual(['reattempt', 'opt-out']);
    expect(c.tms()).toMatchObject({ opted_out: true, next_attempt: TOMORROW });
    expect(c.booked()).toHaveLength(1);
    expect(await c.ask('hello?')).toEqual([]);
    await app().pass(3 * 60 * MIN);
    expect((await c.bot()).slice(-2)).toEqual(['done.reattempt', 'stop.done']);
    expect(posts(c)).toHaveLength(2);
  });
});

describe('who a STOP covers', () => {
  const PHONE = '9811100001';

  it('S5: STOP under one key; the same phone under another key still gets its chat and its booking', async () => {
    const a = await app().chat(KEY_A, { phone: PHONE });
    expect(await a.ask('STOP')).toEqual([stopDone]);
    const b = await confirming(KEY_B, { phone: PHONE });
    expect(await b.ask('yes')).toEqual([BOOKED]);
    expect(b.tms()).toMatchObject({ opted_out: false, next_attempt: TOMORROW });
    expect(a.tms().opted_out).toBe(true);
  });

  it('S14: STOP on one sandbox NDR, then a chat for another with the same shared phone: its booking is saved', async () => {
    const a = await app().chat(KEY_A, { phone: SHARED_PHONE });
    await a.ask('STOP');
    const b = await confirming(KEY_A, { phone: SHARED_PHONE });
    expect(await b.ask('yes')).toEqual([BOOKED]);
    expect(b.tms()).toMatchObject({ opted_out: false, next_attempt: TOMORROW });
  });

  it('S15: STOP from a normal phone with two shipments: one opt_out write for each, no message about either', async () => {
    const a = await app().chat(KEY_A, { phone: PHONE });
    const b = await confirming(KEY_A, { phone: PHONE });
    const other = await app().chat(KEY_A, { phone: '9811100002' });
    const sentB = await b.bot();
    expect(await a.ask('STOP')).toEqual([stopDone]);

    for (const c of [a, b]) {
      expect(c.tms().opted_out).toBe(true);
      expect(posts(c).map(kindOf)).toEqual(['opt-out']);
    }
    expect(await app().db`select shipment_id from tms_writes where kind = 'opt_out' and status = 'confirmed'`).toHaveLength(2);
    expect(await b.ask('yes')).toEqual([]);
    await app().pass(3 * 60 * MIN);
    expect((await a.bot()).at(-1)).toBe('stop.done');
    expect(await b.bot()).toEqual(sentB);
    expect(b.booked()).toHaveLength(0);
    // Somebody else's chat goes on: it got its reminder.
    expect(other.tms().opted_out).toBe(false);
    expect((await other.bot()).at(-1)).toBe('reminder');
  });
});
