// Finds the days, parts of the day and hours in a message (sections 8.2 and 8.4), for the local reader.
import type { Slot } from '../rules/dates.ts';
import type { ReadResult } from './reader.ts';
import * as W from './words.ts';

export type Day = ReadResult['day'];

// ---------- days ----------

export type Found = { day: Day; at: number; end: number };

// The parts of a sentence: split at commas, full stops and the like.
export function clauses(text: string): { text: string; at: number }[] {
  const out: { text: string; at: number }[] = [];
  const re = /[^,.;!?।]+/gu;
  for (const m of text.matchAll(re)) out.push({ text: m[0], at: m.index! });
  return out;
}

export function isPast(clause: string): boolean {
  return W.PAST.test(clause) || (W.HINGLISH.test(clause) && W.PAST_HINGLISH.test(clause));
}

// Every day the clause asks for, in order. Longer phrases are taken first and blanked out.
export function daysIn(clause: string): Found[] {
  let s = clause;
  const found: Found[] = [];
  const take = (re: RegExp, make: (m: RegExpExecArray) => Day | null) => {
    const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
    for (const m of s.matchAll(g)) {
      const day = make(m as unknown as RegExpExecArray);
      if (!day) continue;
      found.push({ day, at: m.index!, end: m.index! + m[0].length });
      s = s.slice(0, m.index!) + ' '.repeat(m[0].length) + s.slice(m.index! + m[0].length);
    }
  };
  take(W.NOW, () => ({ type: 'now' }));
  take(W.NEXT_WEEK, () => ({ type: 'offset', offsetDays: 7 }));
  take(W.AFTER_N_DAYS, (m) => ({ type: 'offset', offsetDays: Number(m[1] ?? m[2] ?? m[3]) }));
  take(W.DATE_OF_MONTH, (m) => {
    const month = m[2] ? W.monthOf(m[2]) : 0;
    return month ? { type: 'calendar', dayOfMonth: Number(m[1]), month } : { type: 'calendar', dayOfMonth: Number(m[1]) };
  });
  take(W.MONTH_FIRST, (m) => ({ type: 'calendar', dayOfMonth: Number(m[2]), month: W.monthOf(m[1]!) }));
  take(W.ORDINAL_DATE, (m) => ({ type: 'calendar', dayOfMonth: Number(m[1]) }));
  for (const { offset, re } of W.DAY_WORDS) take(re, () => ({ type: 'offset', offsetDays: offset }));
  for (const [name, re] of W.WEEKDAY_WORDS) take(re, () => ({ type: 'weekday', weekday: name as Day['weekday'] }));
  return found.sort((a, b) => a.at - b.at);
}

// Section 8.2: ignore a day in a part about the past. The last choice wins; of two possible days
// ("kal ya parso") the first. Refused days are already taken out (negation.ts); a day in `weakDays`
// had only its time refused, so it counts when another time is given and no other day.
export function readDay(text: string, weakDays: number[] = []): { day: Day; clause?: { text: string; at: number }; unsure: boolean } {
  const found: (Found & { clause: { text: string; at: number } })[] = [];
  for (const clause of clauses(text)) {
    if (isPast(clause.text)) continue;
    for (const f of daysIn(clause.text)) found.push({ ...f, clause });
  }
  const strong = found.filter((f) => !weakDays.includes(f.clause.at + f.at));
  const picked = strong.length > 0 || !hasTime(text) ? strong : found;
  if (picked.length === 0) return { day: { type: 'none' }, unsure: false };
  const [first, second] = picked;
  if (second && W.OR_WORD.test(text.slice(first!.clause.at + first!.end, second.clause.at + second.at))) {
    return { day: first!.day, clause: first!.clause, unsure: true };
  }
  const last = picked.at(-1)!;
  return { day: last.day, clause: last.clause, unsure: false };
}

// ---------- slots and hours ----------

export function firstSlot(text: string): Slot | null {
  let best: { slot: Slot; at: number } | null = null;
  for (const [slot, re] of W.SLOT_WORDS) {
    const m = re.exec(text);
    if (m && (!best || m.index < best.at)) best = { slot, at: m.index };
  }
  return best?.slot ?? null;
}

// Hour words. 1 to 7 with no am, pm or part of day is taken as afternoon or evening.
function clockHour(h: number, marker: string | undefined, slot: Slot | null): number | undefined {
  if (h > 23) return undefined;
  const m = (marker ?? '').toLowerCase();
  if (m === 'am') return h === 12 ? 0 : h;
  if (m === 'pm') return h < 12 ? h + 12 : h;
  if (slot === 'morning') return h;
  if (slot === 'evening' || slot === 'afternoon') return h < 12 && !(slot === 'afternoon' && h >= 11) ? h + 12 : h;
  return h >= 1 && h <= 7 ? h + 12 : h;
}

const HOUR_MARK = '(?:baje|bje|बजे|o\'?clock|மணிக்கு|மணி)';
const RANGE = new RegExp(`(?<![\\d,])(\\d{1,2})\\s*(am|pm)?\\s*${HOUR_MARK}?(?:\\s*(?:to|se|till)\\s*|\\s+[-–]\\s+)(\\d{1,2})\\s*(am|pm)?(?!\\d)(?!\\s*(?:days?|din|दिन))`, 'iu');
const FROM = new RegExp(`\\bafter\\s+(\\d{1,2})\\s*(am|pm)?(?!\\d)|(?<![\\d,])(\\d{1,2})\\s*(am|pm)?\\s*${HOUR_MARK}?\\s*(?:ke baad|ke bad|के बाद|onwards|க்கு மேல்|பிறகு)`, 'iu');
const TO = new RegExp(`\\bbefore\\s+(\\d{1,2})\\s*(am|pm)?(?!\\d)|(?<![\\d,])(\\d{1,2})\\s*(am|pm)?\\s*${HOUR_MARK}?\\s*(?:se pehle|से पहले|tak|तक|க்குள்)`, 'iu');
const AT = new RegExp(`(?<![\\d,/-])(\\d{1,2})\\s*(?:(am|pm)\\b|${HOUR_MARK})|\\bat\\s+(\\d{1,2})(?![\\d/:-])`, 'iu');

export function readHours(text: string, slot: Slot | null): { hourFrom?: number; hourTo?: number } {
  let m = RANGE.exec(text);
  if (m) {
    const toMarker = m[4];
    const fromMarker = m[2] ?? (toMarker === 'am' ? 'am' : undefined);
    const hourTo = clockHour(Number(m[3]), toMarker, null);
    const hourFrom = clockHour(Number(m[1]), fromMarker, slot);
    return { ...(hourFrom !== undefined ? { hourFrom } : {}), ...(hourTo !== undefined ? { hourTo } : {}) };
  }
  if ((m = FROM.exec(text))) {
    const h = clockHour(Number(m[1] ?? m[3]), m[2] ?? m[4], slot);
    return h === undefined ? {} : { hourFrom: h };
  }
  if ((m = TO.exec(text))) {
    const h = clockHour(Number(m[1] ?? m[3]), m[2] ?? m[4], slot);
    return h === undefined ? {} : { hourTo: h };
  }
  if ((m = AT.exec(text))) {
    const h = clockHour(Number(m[1] ?? m[3]), m[2], slot);
    return h === undefined ? {} : { hourFrom: h };
  }
  return {};
}

function hasTime(text: string): boolean {
  return firstSlot(text) !== null || Object.keys(readHours(text, null)).length > 0;
}

// Where a sentence names an hour or a range of hours.
export const HOURS = [RANGE, FROM, TO, AT];
