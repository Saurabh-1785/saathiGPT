// Sections 8.2 to 8.4: every table row is a test. Dates are in December 2026:
// Mon 21, Tue 22, Wed 23, Thu 24, Fri 25, Sat 26, Sun 27, Mon 28, Tue 29, Wed 30.
import { describe, expect, it } from 'vitest';
import { checkBeforeWrite, DEFAULT_CLOSES, isSlotOpen, planBooking, slotFromTime, validDays, type DayAsked, type TimeAsked } from '../../src/rules/dates.ts';

const at = (iso: string) => new Date(iso);
const WED_10 = at('2026-12-23T10:00:00+05:30');
const plan = (day: DayAsked, time: TimeAsked, when = WED_10) => planBooking(day, time, when, DEFAULT_CLOSES);
const off = (n: number): DayAsked => ({ type: 'offset', offsetDays: n });
const wd = (w: DayAsked['weekday']): DayAsked => ({ type: 'weekday', weekday: w });
const slot = (s: TimeAsked['slot']): TimeAsked => ({ slot: s });

describe('8.2 valid days', () => {
  it('are today to today + 3, never a Sunday', () => {
    expect(validDays(at('2026-12-21T10:00:00+05:30'))).toEqual(['2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24']);
    expect(validDays(at('2026-12-22T10:00:00+05:30'))).toEqual(['2026-12-22', '2026-12-23', '2026-12-24', '2026-12-25']);
    expect(validDays(WED_10)).toEqual(['2026-12-23', '2026-12-24', '2026-12-25', '2026-12-26']);
  });

  it('use the Indian date: 00:30 IST is already the next day', () => {
    expect(validDays(at('2026-12-23T19:00:00Z'))[0]).toBe('2026-12-24');
  });
});

describe('8.2 what the customer says', () => {
  it('aaj, today: today, if the slot is still open', () => {
    expect(plan(off(0), slot('afternoon'))).toEqual({ template: 'confirm.reattempt', date: '2026-12-23', slot: 'afternoon' });
    expect(plan(off(0), slot('morning'))).toEqual({ template: 'confirm.slot_passed', date: '2026-12-23', slot: 'afternoon' });
  });

  it('kal, tomorrow: today + 1', () => {
    expect(plan(off(1), slot('evening'))).toEqual({ template: 'confirm.reattempt', date: '2026-12-24', slot: 'evening' });
  });

  it('parso, day after tomorrow: today + 2', () => {
    expect(plan(off(2), slot('morning'))).toEqual({ template: 'confirm.reattempt', date: '2026-12-25', slot: 'morning' });
  });

  it('3 din baad, in 3 days: today + 3', () => {
    expect(plan(off(3), slot('morning'))).toEqual({ template: 'confirm.reattempt', date: '2026-12-26', slot: 'morning' });
  });

  it('a weekday: the next such day', () => {
    expect(plan(wd('friday'), slot('evening'))).toEqual({ template: 'confirm.reattempt', date: '2026-12-25', slot: 'evening' });
    expect(plan(wd('saturday'), slot('morning'))).toEqual({ template: 'confirm.reattempt', date: '2026-12-26', slot: 'morning' });
  });

  it("today's weekday: today if the slot is open, otherwise too far", () => {
    expect(plan(wd('wednesday'), slot('evening'))).toEqual({ template: 'confirm.reattempt', date: '2026-12-23', slot: 'evening' });
    expect(plan(wd('wednesday'), slot('morning'))).toEqual({ template: 'confirm.too_far', date: '2026-12-26', slot: 'morning' });
  });

  it('"28 tareekh": the next 28th', () => {
    const fri = at('2026-12-25T10:00:00+05:30');
    expect(plan({ type: 'calendar', dayOfMonth: 28 }, slot('morning'), fri)).toEqual({ template: 'confirm.reattempt', date: '2026-12-28', slot: 'morning' });
    expect(plan({ type: 'calendar', dayOfMonth: 28, month: 12 }, slot('morning'), fri)).toMatchObject({ date: '2026-12-28' });
    expect(plan({ type: 'calendar', dayOfMonth: 2 }, slot('morning'), at('2026-12-30T10:00:00+05:30'))).toMatchObject({ date: '2027-01-02' });
  });

  it('"next week", "after 5 days", a date past the limit: too far', () => {
    for (const day of [off(7), off(5), { type: 'calendar', dayOfMonth: 30 } as DayAsked, { type: 'calendar', dayOfMonth: 28 } as DayAsked]) {
      expect(plan(day, slot('evening'))).toEqual({ template: 'confirm.too_far', date: '2026-12-26', slot: 'evening' });
    }
  });

  it('"any day", "kabhi bhi": the first valid day from tomorrow; ask only for the slot', () => {
    expect(plan({ type: 'any' }, slot('none'))).toEqual({ template: 'ask.slot', date: '2026-12-24' });
    expect(plan({ type: 'any' }, slot('evening'))).toEqual({ template: 'confirm.reattempt', date: '2026-12-24', slot: 'evening' });
    // On Saturday, tomorrow is Sunday, so Monday.
    expect(plan({ type: 'any' }, slot('none'), at('2026-12-26T10:00:00+05:30'))).toEqual({ template: 'ask.slot', date: '2026-12-28' });
  });

  it('"any time" with a day: morning on that day', () => {
    expect(plan(off(1), slot('any'))).toEqual({ template: 'confirm.reattempt', date: '2026-12-24', slot: 'morning' });
  });

  it('"now", "abhi bhej do": the first open slot, starting today', () => {
    expect(plan({ type: 'now' }, slot('none'))).toEqual({ template: 'confirm.reattempt', date: '2026-12-23', slot: 'afternoon' });
    expect(plan({ type: 'now' }, slot('none'), at('2026-12-23T17:00:00+05:30'))).toEqual({ template: 'confirm.reattempt', date: '2026-12-24', slot: 'morning' });
  });

  it('asks for what is missing', () => {
    expect(plan({ type: 'none' }, slot('none'))).toEqual({ template: 'ask.day_slot' });
    expect(plan({ type: 'none' }, slot('evening'))).toEqual({ template: 'ask.day', slot: 'evening' });
    expect(plan(off(1), slot('none'))).toEqual({ template: 'ask.slot', date: '2026-12-24' });
  });

  it('today with no slot, when every slot today is closed: the next valid day, noted for ask.slot_today_gone', () => {
    expect(plan(off(0), slot('none'), at('2026-12-23T16:30:00+05:30'))).toEqual({ template: 'ask.slot', date: '2026-12-24', note: 'today_gone' });
    expect(plan(off(0), slot('none'), at('2026-12-26T17:00:00+05:30'))).toEqual({ template: 'ask.slot', date: '2026-12-28', note: 'today_gone' });
    // While a slot is still open today, today stays.
    expect(plan(off(0), slot('none'))).toEqual({ template: 'ask.slot', date: '2026-12-23' });
  });

  it('too far without a slot keeps the last valid day and asks for the slot', () => {
    expect(plan(off(7), slot('none'))).toEqual({ template: 'ask.slot', date: '2026-12-26', note: 'too_far' });
  });
});

describe('8.3 Sundays', () => {
  const sunday = wd('sunday');

  it('Mon, Tue, Wed: too far, so the last valid day', () => {
    expect(plan(sunday, slot('morning'), at('2026-12-21T10:00:00+05:30'))).toEqual({ template: 'confirm.too_far', date: '2026-12-24', slot: 'morning' });
    expect(plan(sunday, slot('morning'), at('2026-12-22T10:00:00+05:30'))).toEqual({ template: 'confirm.too_far', date: '2026-12-25', slot: 'morning' });
    expect(plan(sunday, slot('morning'))).toEqual({ template: 'confirm.too_far', date: '2026-12-26', slot: 'morning' });
  });

  it('Thu 24: valid days Thu, Fri, Sat; Sun 27 is day +3, so Sat 26, because Monday is day +4', () => {
    const thu = at('2026-12-24T10:00:00+05:30');
    expect(validDays(thu)).toEqual(['2026-12-24', '2026-12-25', '2026-12-26']);
    expect(plan(sunday, slot('morning'), thu)).toEqual({ template: 'confirm.sunday', date: '2026-12-26', slot: 'morning' });
    expect(plan(off(3), slot('evening'), thu)).toEqual({ template: 'confirm.sunday', date: '2026-12-26', slot: 'evening' });
  });

  it('Fri 25: valid days Fri, Sat, Mon; Sun 27 gives Mon 28', () => {
    const fri = at('2026-12-25T10:00:00+05:30');
    expect(validDays(fri)).toEqual(['2026-12-25', '2026-12-26', '2026-12-28']);
    expect(plan(sunday, slot('morning'), fri)).toEqual({ template: 'confirm.sunday', date: '2026-12-28', slot: 'morning' });
    expect(plan(off(2), slot('morning'), fri)).toEqual({ template: 'confirm.sunday', date: '2026-12-28', slot: 'morning' });
  });

  it('Sat 26: valid days Sat, Mon, Tue; "kal" is Sun 27, so Mon 28', () => {
    const sat = at('2026-12-26T10:00:00+05:30');
    expect(validDays(sat)).toEqual(['2026-12-26', '2026-12-28', '2026-12-29']);
    expect(plan(off(1), slot('evening'), sat)).toEqual({ template: 'confirm.sunday', date: '2026-12-28', slot: 'evening' });
  });

  it('Sun 27: valid days Mon, Tue, Wed; "aaj" gives Mon 28', () => {
    const sun = at('2026-12-27T10:00:00+05:30');
    expect(validDays(sun)).toEqual(['2026-12-28', '2026-12-29', '2026-12-30']);
    expect(plan(off(0), slot('afternoon'), sun)).toEqual({ template: 'confirm.sunday', date: '2026-12-28', slot: 'afternoon' });
  });

  it('a Sunday without a slot asks for the slot on the offered day', () => {
    expect(plan(sunday, slot('none'), at('2026-12-25T10:00:00+05:30'))).toEqual({ template: 'ask.slot', date: '2026-12-28', note: 'sunday' });
  });
});

describe('8.4 slots', () => {
  it('a start hour below 12 is morning', () => {
    expect(slotFromTime({ slot: 'none', hourFrom: 7 })).toBe('morning');
    expect(slotFromTime({ slot: 'none', hourFrom: 11 })).toBe('morning');
  });

  it('12 to 15 is afternoon', () => {
    expect(slotFromTime({ slot: 'none', hourFrom: 12 })).toBe('afternoon');
    expect(slotFromTime({ slot: 'none', hourFrom: 15 })).toBe('afternoon');
  });

  it('16 or later is evening', () => {
    expect(slotFromTime({ slot: 'none', hourFrom: 16 })).toBe('evening');
    expect(slotFromTime({ slot: 'none', hourFrom: 18 })).toBe('evening');
  });

  it('only an end hour ("before 11"): the end hour minus 1', () => {
    expect(slotFromTime({ slot: 'none', hourTo: 11 })).toBe('morning');
    expect(slotFromTime({ slot: 'none', hourTo: 13 })).toBe('afternoon');
    expect(slotFromTime({ slot: 'none', hourTo: 17 })).toBe('evening');
  });

  it('a range over two slots ("10 to 6") asks ask.slot', () => {
    expect(slotFromTime({ slot: 'none', hourFrom: 10, hourTo: 18 })).toBe('unclear');
    expect(plan(off(1), { slot: 'morning', hourFrom: 10, hourTo: 18 })).toEqual({ template: 'ask.slot', date: '2026-12-24' });
    expect(slotFromTime({ slot: 'none', hourFrom: 9, hourTo: 11 })).toBe('morning');
  });

  it('two slots ("subah ya shaam"): the first one named, which the reader passes as the slot', () => {
    expect(slotFromTime({ slot: 'morning' })).toBe('morning');
  });

  it('an hour wins over a slot word', () => {
    expect(slotFromTime({ slot: 'morning', hourFrom: 17 })).toBe('evening');
  });

  it("today's slots close at 09:00, 12:00 and 16:00", () => {
    const d = '2026-12-23';
    expect(isSlotOpen(d, 'morning', at('2026-12-23T08:59:00+05:30'), DEFAULT_CLOSES)).toBe(true);
    expect(isSlotOpen(d, 'morning', at('2026-12-23T09:00:00+05:30'), DEFAULT_CLOSES)).toBe(false);
    expect(isSlotOpen(d, 'afternoon', at('2026-12-23T11:59:00+05:30'), DEFAULT_CLOSES)).toBe(true);
    expect(isSlotOpen(d, 'afternoon', at('2026-12-23T12:00:00+05:30'), DEFAULT_CLOSES)).toBe(false);
    expect(isSlotOpen(d, 'evening', at('2026-12-23T15:59:00+05:30'), DEFAULT_CLOSES)).toBe(true);
    expect(isSlotOpen(d, 'evening', at('2026-12-23T16:00:00+05:30'), DEFAULT_CLOSES)).toBe(false);
    expect(isSlotOpen('2026-12-24', 'morning', at('2026-12-23T23:00:00+05:30'), DEFAULT_CLOSES)).toBe(true);
  });

  it('closing times are settings', () => {
    expect(isSlotOpen('2026-12-23', 'morning', WED_10, { ...DEFAULT_CLOSES, morning: 11 })).toBe(true);
  });

  it("if today's slot is closed, the next open slot with confirm.slot_passed", () => {
    expect(plan(off(0), slot('afternoon'), at('2026-12-23T13:00:00+05:30'))).toEqual({ template: 'confirm.slot_passed', date: '2026-12-23', slot: 'evening' });
    expect(plan(off(0), slot('evening'), at('2026-12-23T16:30:00+05:30'))).toEqual({ template: 'confirm.slot_passed', date: '2026-12-24', slot: 'morning' });
    // Saturday evening, after closing: Sunday is skipped.
    expect(plan(off(0), slot('evening'), at('2026-12-26T17:00:00+05:30'))).toEqual({ template: 'confirm.slot_passed', date: '2026-12-28', slot: 'morning' });
  });
});

describe('8.2 check the date again before the write', () => {
  it('is still fine the next morning for a day that is still valid', () => {
    expect(checkBeforeWrite('2026-12-24', 'morning', at('2026-12-24T00:00:01+05:30'), DEFAULT_CLOSES)).toBe(true);
  });

  it('refuses a day that midnight has made the past', () => {
    expect(checkBeforeWrite('2026-12-23', 'evening', at('2026-12-24T00:00:01+05:30'), DEFAULT_CLOSES)).toBe(false);
  });

  it("refuses today's slot after it closed, and a Sunday", () => {
    expect(checkBeforeWrite('2026-12-23', 'morning', WED_10, DEFAULT_CLOSES)).toBe(false);
    expect(checkBeforeWrite('2026-12-27', 'morning', WED_10, DEFAULT_CLOSES)).toBe(false);
  });
});
