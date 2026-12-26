// A long outage must not keep the database awake (rule 9): whatever has to wait is tried again at the full
// hour, all of it together, with the same keys and without a new timeline row for each try.
import { describe, expect, it } from 'vitest';
import { render } from '../../src/chat/templates.ts';
import { type TimedChat, useTimedApp } from '../timed-app.ts';

const OWN_KEY = 'tms_own_key';
const MIN = 60_000;
const HOUR = 60 * MIN;
// The sync is on, as in the live app: its polls run into the rejected key too.
const app = useTimedApp(undefined, { SYNC_ENABLED: 'true' });
const noted = render('write.noted', 'en');
const posts = () => app().fake.requests.filter((r) => r.method === 'POST');
const rows = async (type: string) => (await app().db<{ n: number }>`select count(*)::int as n from shipment_events where type = ${type}`)[0]!.n;
const minuteOf = (t: number) => new Date(t).toISOString().slice(14, 16);

async function chats(n: number): Promise<TimedChat[]> {
  const all: TimedChat[] = [];
  for (let i = 0; i < n; i++) all.push(await app().chat(OWN_KEY));
  return all;
}

describe('the TMS refuses our key for 4 hours', () => {
  it('12 opt-outs and 3 bookings wake the database once an hour, add no timeline rows, and all arrive once when the key works again', async () => {
    const [a, b, c, ...stopped] = await chats(15);
    const booked = [a!, b!, c!];
    for (const x of booked) await x.ask('tomorrow morning');
    await app().pass(3 * MIN);
    app().fake.rejectedKeys.add(OWN_KEY);
    for (const x of booked) expect(await x.ask('yes')).toEqual([noted]);
    for (const x of stopped) expect(await x.ask('STOP')).toEqual([render('stop.done', 'en')]);
    const [started, retried] = [await rows('tms_write_started'), await rows('tms_write_retry')];
    expect([started, retried]).toEqual([15, 0]);
    await app().pass(10 * MIN);

    const from = Date.now();
    await app().pass(4 * HOUR);

    const wakes = app().wakeUps(from);
    expect(wakes).toHaveLength(4);
    // 11:00 in India is 05:30 UTC.
    expect(wakes.map(minuteOf)).toEqual(['30', '30', '30', '30']);
    expect([await rows('tms_write_started'), await rows('tms_write_retry'), await rows('tms_readback')]).toEqual([started, retried, 0]);
    expect(await app().db`select 1 from tms_writes where status in ('queued', 'unknown')`).toHaveLength(15);

    app().fake.rejectedKeys.clear();
    await app().pass(HOUR);
    for (const x of booked) {
      expect(x.booked()).toHaveLength(1);
      expect((await x.bot()).at(-1)).toBe('done.reattempt');
    }
    for (const x of stopped) expect(x.tms().opted_out).toBe(true);
    // One key per change, from the first try to the last.
    for (const x of [...booked, ...stopped]) {
      const [write] = await x.writes();
      expect(new Set(posts().filter((r) => r.path.includes(x.awb)).map((r) => r.idem))).toEqual(new Set([write!.id]));
      expect(write).toMatchObject({ status: 'confirmed', attempts: 1 });
    }
  }, 120_000);

  it('a booking whose first answer was lost waits for the full hour too, and is never sent with a new key', async () => {
    const [c] = await chats(1);
    await c!.ask('tomorrow morning');
    // The TMS saves the booking, the answer is lost, and from then on the key is refused.
    app().fake.loseResponse(1, 'reattempt');
    app().fake.onWrite = () => void setTimeout(() => app().fake.rejectedKeys.add(OWN_KEY), 1);
    expect(await c!.ask('yes')).toEqual([noted]);
    app().fake.onWrite = undefined;
    await app().pass(10 * MIN);
    const from = Date.now();
    await app().pass(2 * HOUR);
    expect(app().wakeUps(from).map(minuteOf)).toEqual(['30', '30']);
    expect((await c!.writes())[0]).toMatchObject({ status: 'unknown' });

    app().fake.rejectedKeys.clear();
    await app().pass(HOUR);
    const [write] = await c!.writes();
    expect(write).toMatchObject({ status: 'confirmed', confirmed_by: 'retry' });
    expect(new Set(posts().map((r) => r.idem))).toEqual(new Set([write!.id]));
    expect(c!.booked()).toHaveLength(1);
  }, 60_000);
});

describe('the TMS answers 500 to writes for hours', () => {
  it('opt-outs from different minutes are repeated together at the full hour, with no new timeline row each time', async () => {
    const all = await chats(6);
    app().fake.failBefore(99_999, 'opt-out');
    for (const x of all) {
      await x.ask('STOP');
      await app().pass(4 * MIN);
    }
    // The first tries, about 14 minutes for each, are over.
    await app().pass(HOUR);
    const [retries, readbacks] = [await rows('tms_write_retry'), await rows('tms_readback')];
    const from = Date.now();
    await app().pass(3 * HOUR);
    expect(app().wakeUps(from).map(minuteOf)).toEqual(['30', '30', '30']);
    expect([await rows('tms_write_retry'), await rows('tms_readback')]).toEqual([retries, readbacks]);

    app().fake.clearFaults();
    await app().pass(HOUR);
    for (const x of all) {
      expect(x.tms().opted_out).toBe(true);
      expect(await x.writes()).toMatchObject([{ kind: 'opt_out', status: 'confirmed' }]);
    }
  }, 120_000);
});

describe('the TMS refuses connections', () => {
  it('for 4 hours: 5 tries one minute apart, then one at each full hour, with one key and no new timeline rows; booked once when it returns', async () => {
    const [c] = await chats(1);
    await c!.ask('tomorrow morning');
    app().fake.refuse(99_999);
    expect(await c!.ask('yes')).toEqual([noted]);
    const started = await rows('tms_write_started');
    const before = posts().length;
    const from = Date.now();
    await app().pass(4 * HOUR);

    const later = posts().slice(before).map((r) => r.at);
    const [minutes, hours] = [later.slice(0, 5), later.slice(5)];
    for (const [i, at] of minutes.entries()) expect(Math.round((at - (minutes[i - 1] ?? from)) / 1000)).toBeCloseTo(60, -1);
    // 11:00, 12:00, 13:00 and 14:00 in India.
    expect(hours.map((at) => new Date(at).toISOString().slice(11, 16))).toEqual(['05:30', '06:30', '07:30', '08:30']);
    expect(app().wakeUps(from + 6 * MIN).map(minuteOf)).toEqual(['30', '30', '30', '30']);
    expect(await rows('tms_write_started')).toBe(started);
    expect((await c!.writes())[0]).toMatchObject({ status: 'queued', attempts: 0 });

    app().fake.clearFaults();
    await app().pass(HOUR);
    const [write] = await c!.writes();
    expect(write).toMatchObject({ status: 'confirmed', attempts: 1 });
    expect(c!.booked()).toHaveLength(1);
    expect(new Set(posts().map((r) => r.idem))).toEqual(new Set([write!.id]));
    expect((await c!.bot()).filter((k) => k === 'done.reattempt')).toHaveLength(1);
  }, 60_000);

  it('a booking whose time passes meanwhile is not sent any more and goes to a person', async () => {
    const [c] = await chats(1);
    // Bookings for this evening close at 16:00.
    await c!.ask('today evening');
    app().fake.refuse(99_999);
    expect(await c!.ask('yes')).toEqual([noted]);
    await app().pass(5.5 * HOUR);
    expect(await c!.conv()).toMatchObject({ state: 'write_pending' });
    await app().pass(HOUR);

    expect(posts().length).toBeGreaterThan(5);
    expect(posts().filter((r) => r.at >= Date.parse('2026-12-23T16:00:00+05:30'))).toEqual([]);
    expect((await c!.writes())[0]).toMatchObject({ status: 'rejected', last_error: 'DATE_PASSED' });
    expect(await c!.conv()).toMatchObject({ state: 'needs_human', handoff_reason: 'write_failed' });
    expect((await c!.bot()).at(-1)).toBe('handoff.customer');
    app().fake.clearFaults();
    await app().pass(2 * HOUR);
    expect(c!.booked()).toHaveLength(0);
  }, 60_000);
});
