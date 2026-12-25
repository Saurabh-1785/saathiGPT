// Dates, Sundays and slots (sections 8.2 to 8.4). Pure: the caller passes the time.
// Turns what the customer asked for into the next step: a proposal to confirm, or a question.
import { addDays, istDate, istMinutes, weekday } from '../clock.ts';

export type Slot = 'morning' | 'afternoon' | 'evening';
export const SLOTS: Slot[] = ['morning', 'afternoon', 'evening'];
export type Weekday = 'sunday' | 'monday' | 'tuesday' | 'wednesday' | 'thursday' | 'friday' | 'saturday';
const WEEKDAYS: Weekday[] = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

// The day part of a ReadResult (section 7.6), plus `any` ("kabhi bhi") and `now` ("abhi bhej do").
export type DayAsked = {
  type: 'none' | 'offset' | 'weekday' | 'calendar' | 'any' | 'now';
  offsetDays?: number;
  weekday?: Weekday | 'none';
  dayOfMonth?: number;
  month?: number;
};

// `any` is "any time".
export type TimeAsked = { slot: Slot | 'none' | 'any'; hourFrom?: number; hourTo?: number };

// Last hour (IST) to book today's slot, from SLOT_CLOSE_*.
export type SlotCloses = Record<Slot, number>;
export const DEFAULT_CLOSES: SlotCloses = { morning: 9, afternoon: 12, evening: 16 };

export type Plan =
  | { template: 'confirm.reattempt' | 'confirm.sunday' | 'confirm.too_far' | 'confirm.slot_passed'; date: string; slot: Slot }
  // The note says why the day changed: ask.slot_too_far, ask.slot_sunday or ask.slot_today_gone.
  | { template: 'ask.slot'; date: string; note?: 'too_far' | 'sunday' | 'today_gone' }
  | { template: 'ask.day'; slot: Slot }
  | { template: 'ask.day_slot' };

const WINDOW_DAYS = 3;

// Today to today + 3 in India, never a Sunday.
export function validDays(at: Date): string[] {
  const today = istDate(at);
  return [0, 1, 2, 3].map((n) => addDays(today, n)).filter((d) => weekday(d) !== 0);
}

function slotOfHour(hour: number): Slot {
  if (hour < 12) return 'morning';
  return hour < 16 ? 'afternoon' : 'evening';
}

// Section 8.4. An hour wins over a slot word. A range over two slots is unclear.
export function slotFromTime(t: TimeAsked): Slot | 'any' | 'unclear' | null {
  const from = t.hourFrom !== undefined ? slotOfHour(t.hourFrom) : null;
  const to = t.hourTo !== undefined ? slotOfHour(Math.max(0, t.hourTo - 1)) : null;
  if (from && to) return from === to ? from : 'unclear';
  if (from || to) return from ?? to;
  return t.slot === 'none' ? null : t.slot;
}

export function isSlotOpen(date: string, slot: Slot, at: Date, closes: SlotCloses): boolean {
  if (!validDays(at).includes(date)) return false;
  return date !== istDate(at) || istMinutes(at) < closes[slot] * 60;
}

// Section 8.2: run again just before the write, in case midnight or a closing time has passed.
export function checkBeforeWrite(date: string, slot: Slot, at: Date, closes: SlotCloses): boolean {
  return isSlotOpen(date, slot, at, closes);
}

// Every open (day, slot) from now on, in order.
function openSlots(at: Date, closes: SlotCloses): { date: string; slot: Slot }[] {
  return validDays(at).flatMap((date) => SLOTS.filter((s) => isSlotOpen(date, s, at, closes)).map((slot) => ({ date, slot })));
}

export function nextOpenAfter(date: string, slot: Slot, at: Date, closes: SlotCloses): { date: string; slot: Slot } {
  const all = openSlots(at, closes);
  const later = all.find((o) => o.date > date || (o.date === date && SLOTS.indexOf(o.slot) > SLOTS.indexOf(slot)));
  return later ?? all.at(-1)!;
}

// The date the customer means, before checking the window. Null: no day given.
export function askedDate(day: DayAsked, today: string): string | null {
  switch (day.type) {
    case 'offset':
      return addDays(today, day.offsetDays ?? 0);
    case 'weekday': {
      const wanted = WEEKDAYS.indexOf(day.weekday as Weekday);
      if (wanted < 0) return null;
      return addDays(today, (wanted - weekday(today) + 7) % 7);
    }
    case 'calendar': {
      if (!day.dayOfMonth) return null;
      // The next such date, today included.
      for (let n = 0; n < 400; n++) {
        const d = addDays(today, n);
        const [, m, dom] = d.split('-').map(Number);
        if (dom === day.dayOfMonth && (!day.month || m === day.month)) return d;
      }
      return null;
    }
    default:
      return null;
  }
}

export function planBooking(day: DayAsked, time: TimeAsked, at: Date, closes: SlotCloses): Plan {
  const today = istDate(at);
  const valid = validDays(at);
  const lastValid = valid.at(-1)!;
  const wanted = slotFromTime(time);

  if (day.type === 'now') {
    const first = openSlots(at, closes)[0]!;
    return { template: 'confirm.reattempt', ...first };
  }

  let date: string | null;
  let note: 'too_far' | 'sunday' | undefined;
  if (day.type === 'any') {
    date = valid.find((d) => d > today)!;
  } else {
    date = askedDate(day, today);
    if (date === null) {
      if (wanted === 'morning' || wanted === 'afternoon' || wanted === 'evening') return { template: 'ask.day', slot: wanted };
      return { template: 'ask.day_slot' };
    }
    if (date > addDays(today, WINDOW_DAYS)) {
      date = lastValid;
      note = 'too_far';
    } else if (weekday(date) === 0) {
      // Section 8.3: the next valid day if it is inside the window, otherwise the last one before it.
      date = valid.find((d) => d > date!) ?? [...valid].reverse().find((d) => d < date!)!;
      note = 'sunday';
    }
  }

  if (wanted === null || wanted === 'unclear') {
    if (!note && date === today && !SLOTS.some((sl) => isSlotOpen(date!, sl, at, closes))) {
      return { template: 'ask.slot', date: valid.find((d) => d > today)!, note: 'today_gone' };
    }
    return note ? { template: 'ask.slot', date, note } : { template: 'ask.slot', date };
  }

  // "Any time" on that day: the first open slot, which is morning on any later day.
  const slot: Slot = wanted === 'any' ? (SLOTS.find((s) => isSlotOpen(date!, s, at, closes)) ?? 'morning') : wanted;

  if (note === 'too_far') return { template: 'confirm.too_far', date, slot };
  if (note === 'sunday') return { template: 'confirm.sunday', date, slot };
  if (isSlotOpen(date, slot, at, closes)) return { template: 'confirm.reattempt', date, slot };
  // Today's slot has closed. A weekday that is today is then too far (next week).
  if (day.type === 'weekday') return { template: 'confirm.too_far', date: lastValid, slot };
  return { template: 'confirm.slot_passed', ...nextOpenAfter(date, slot, at, closes) };
}
