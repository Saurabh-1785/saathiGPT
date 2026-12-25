// The local reader: word lists for day, slot, yes, no, money, refusal, prepaid and abuse in four
// languages (section 7.8). It handles every address message, and every message when the LLM is off.
import { detectAddress, isNewAddress, NONE_LANDMARK, parseAddress, type ParsedAddress, splitMessage } from './address.ts';
import { withoutNames } from './clauses.ts';
import type { Intent, ReadResult } from './reader.ts';
import * as W from './words.ts';

type Day = ReadResult['day'];
type Slot = 'morning' | 'afternoon' | 'evening';

const PHONE = /(?<!\d)(?:\+?91[\s-]?|0)?([6-9]\d{4})[\s-]?(\d{5})(?!\d)/u;

// ---------- language ----------

function language(text: string): ReadResult['language'] {
  if (/[\u0B80-\u0BFF]/u.test(text)) return 'ta';
  if (/[\u0900-\u097F]/u.test(text)) return 'hi';
  if (!/\p{L}/u.test(text)) return 'unclear';
  return W.HINGLISH.test(text) ? 'hinglish' : 'en';
}

// ---------- days ----------

type Found = { day: Day; at: number; end: number };

// The parts of a sentence: split at commas, full stops and the like.
function clauses(text: string): { text: string; at: number }[] {
  const out: { text: string; at: number }[] = [];
  const re = /[^,.;!?।]+/gu;
  for (const m of text.matchAll(re)) out.push({ text: m[0], at: m.index! });
  return out;
}

function isPast(clause: string): boolean {
  return W.PAST.test(clause) || (W.HINGLISH.test(clause) && W.PAST_HINGLISH.test(clause));
}

// Every day the clause asks for, in order. Longer phrases are taken first and blanked out.
function daysIn(clause: string): Found[] {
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

// Section 8.2: ignore a day in a part about the past or about not being home, or one followed by
// a no ("kal nahi, parso"). The last choice wins; of two possible days ("kal ya parso") the first.
function readDay(text: string): { day: Day; clause?: { text: string; at: number }; unsure: boolean } {
  const picked: (Found & { clause: { text: string; at: number } })[] = [];
  for (const clause of clauses(text)) {
    if (isPast(clause.text) || W.NOT_HOME.test(clause.text)) continue;
    for (const f of daysIn(clause.text)) {
      if (W.DAY_REJECTED.test(clause.text.slice(f.end))) continue;
      picked.push({ ...f, clause });
    }
  }
  if (picked.length === 0) return { day: { type: 'none' }, unsure: false };
  const [first, second] = picked;
  if (second && W.OR_WORD.test(text.slice(first!.clause.at + first!.end, second.clause.at + second.at))) {
    return { day: first!.day, clause: first!.clause, unsure: true };
  }
  const last = picked.at(-1)!;
  return { day: last.day, clause: last.clause, unsure: false };
}

// ---------- slots and hours ----------

function firstSlot(text: string): Slot | null {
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

function readHours(text: string, slot: Slot | null): { hourFrom?: number; hourTo?: number } {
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

// ---------- address parts ----------

// Section 7.4: a plain yes, a greeting or thanks is never an address part.
function readAddress(text: string, pendingField: string | undefined, addressChat: boolean): ParsedAddress | undefined {
  if (W.isPlainYes(text) || W.GREETING.test(text) || W.THANKS.test(text)) return undefined;
  const parsed = parseAddress(text);
  // The answer without a request beside it ("Lajpat gate, jaldi bhejo"), or nothing if it is only a request.
  const split = splitMessage(text);
  const answer = split.address.replace(/[.!।]+$/u, '').trim();
  const unsure = split.unsure.length ? { unsure: split.unsure } : {};
  if (pendingField === 'landmark') {
    if (NONE_LANDMARK.test(text)) return { landmark: '' };
    if (parsed.landmark !== undefined || parsed.pincode || parsed.badPincode) return parsed;
    return answer ? { landmark: answer, ...unsure } : undefined;
  }
  if (pendingField === 'line1' && !parsed.line1 && !parsed.pincode && !parsed.badPincode) {
    if (!answer && parsed.landmark === undefined) return undefined;
    return { ...parsed, ...(answer && parsed.landmark === undefined ? { line1: answer, ...unsure } : {}) };
  }
  const asked = addressChat || pendingField === 'address' || pendingField === 'pincode' || pendingField === 'pincode_city';
  // Section 7.3: found by the detector is not yet a new address.
  const signal = detectAddress(text) && isNewAddress(text);
  if (!asked && !signal) return undefined;
  // With a clear signal ("my pincode is wrong") the goal is a new address even before any part is known.
  return Object.keys(parsed).length || signal ? parsed : undefined;
}

// ---------- the reader ----------

// Section 8.2: a message of only day, slot or time words and fillers ("today", "aaj please").
const WHEN_FILLERS = W.word('please|pls|plz|ko|ke|ka|mein|me|on|at|in|the|by|se|tak|only|bhi|hi|ok|sure|is fine|fine|को|में|தான்');
function isBareWhen(text: string): boolean {
  let s = text.toLowerCase();
  for (const { re } of W.DAY_WORDS) s = s.replace(new RegExp(re.source, 'giu'), ' ');
  for (const [, re] of W.WEEKDAY_WORDS) s = s.replace(new RegExp(re.source, 'giu'), ' ');
  for (const [, re] of W.SLOT_WORDS) s = s.replace(new RegExp(re.source, 'giu'), ' ');
  s = s.replace(new RegExp(WHEN_FILLERS.source, 'giu'), ' ').replace(/\d{1,2}\s*(?:am|pm|baje|बजे)?/giu, ' ');
  return s.replace(/[\s,.!।?]+/gu, '') === '';
}

// Verbs that only ask us to deliver, and the particles that go with them.
const DELIVERY_ONLY = W.word(
  'deliver\\w*|send|come|bring|bhej\\w*|bhijwa\\w*|aa ?jao|aa jaiye|aana|aa jana|laao|le aao|do|de do|dena|dijiye|dijie|kar do|karna|it|us|' +
  'भेज\\S*|भिजवा\\S*|आ जा\\S*|दो|देना|दीजिए|डिलीवर\\S*|வாருங்கள்|வாங்க|அனுப்பு\\S*|கொண்டு\\S*|vaanga|vanga|anuppunga|anupunga|kondu',
);

// Section 7.1, row 5: the message holds no word the local reader does not know, such as a bare
// "kal" or "parso bhej do". Only day, weekday, slot and time words, delivery verbs and fillers,
// with at least one day, slot or time in it: a message of only fillers is not understood.
export function onlyKnownWords(raw: string): boolean {
  const normal = W.normalize(raw);
  const when = /\d/.test(normal)
    || W.DAY_WORDS.some(({ re }) => re.test(normal))
    || W.WEEKDAY_WORDS.some(([, re]) => re.test(normal))
    || W.SLOT_WORDS.some(([, re]) => re.test(normal));
  return when && isBareWhen(normal.replace(new RegExp(DELIVERY_ONLY.source, 'giu'), ' '));
}

export function readLocal(raw: string, ctx: { pendingField?: string | null; addressChat?: boolean }): ReadResult {
  const text = W.normalize(raw);
  const pending = ctx.pendingField ?? undefined;
  const base = { source: 'local' as const, language: language(text), rtoReason: 'none' as const };
  const plain = (intent: Intent): ReadResult => ({ ...base, intents: [intent], day: { type: 'none' }, slot: 'none', confidence: 'high' });

  const address = readAddress(text, pending, ctx.addressChat ?? false);
  if (!address) {
    if (W.isPlainYes(text)) return plain('confirm_yes');
    if (W.NO.test(text)) return plain('confirm_no');
    if (W.HELP.test(text)) return plain('want_human');
    if (W.GREETING.test(text)) return plain('greeting');
  }

  // Beside an address only the request is read for a day and a time, so "Sunday Market Road" is no Sunday.
  const asked = withoutNames(address ? splitMessage(text).request : text);
  const { day: foundDay, clause, unsure } = readDay(asked);
  const slotText = clause?.text ?? asked;
  const namedSlot = firstSlot(slotText) ?? firstSlot(asked);
  const anyPhrase = W.ANY_DAY.test(asked) || W.ANY_TIME.test(asked);
  let day: Day = foundDay;
  let slot: ReadResult['slot'] = namedSlot ?? 'none';
  if (anyPhrase && day.type !== 'none' && day.type !== 'any' && !namedSlot) slot = 'any';
  else if (W.ANY_DAY.test(asked) && day.type === 'none') day = { type: 'any' };
  const hours = readHours(asked, namedSlot);

  const asksDelivery = day.type !== 'none' || slot !== 'none' || hours.hourFrom !== undefined || hours.hourTo !== undefined || W.DELIVERY_VERB.test(asked);
  const intents: Intent[] = [];
  let rtoReason: ReadResult['rtoReason'] = 'none';
  const lower = text.toLowerCase();
  if (W.YES_START.test(text)) intents.push('confirm_yes');
  if (W.MONEY.test(lower)) intents.push('ask_money');
  if (W.NOT_ORDERED.test(lower)) {
    intents.push('refuse');
    rtoReason = 'not_ordered';
  } else if (W.DOES_NOT_WANT.test(lower) || (W.SOFT_REFUSAL.test(lower) && !asksDelivery)) {
    intents.push('refuse');
    rtoReason = 'does_not_want';
  }
  if (W.PAY_ONLINE.test(lower) && !W.NO_ONLINE.test(lower)) intents.push('pay_online');
  const verb = W.DELIVERY_VERB.test(asked);
  const today = day.type === 'offset' && day.offsetDays === 0;
  const wantsDay = (day.type !== 'none' && !today) || (today && (verb || isBareWhen(asked))) || day.type === 'now';
  if (wantsDay || slot !== 'none' || hours.hourFrom !== undefined || hours.hourTo !== undefined) intents.push('reschedule');
  if (address) intents.push('fix_address');
  if (W.WANT_HUMAN.test(lower)) intents.push('want_human');
  if (W.ALREADY_RECEIVED.test(lower)) intents.push('already_received');
  if (W.COURIER_NEVER_CAME.test(lower)) intents.push('courier_never_came');
  if (W.ASK_ORDER.test(lower)) intents.push('ask_order');
  if (W.ABUSE.test(lower)) intents.push('abuse');
  if (W.OFF_TOPIC.test(lower)) intents.push('off_topic');
  if (W.WANTS_DELIVERY.test(lower) && !intents.some((i) => i === 'reschedule' || i === 'refuse' || i === 'pay_online')) {
    intents.push('wants_delivery');
  }
  if (intents.length === 0 || (intents.length === 1 && intents[0] === 'confirm_yes' && !W.isPlainYes(text))) intents.push('unclear');

  const phone = PHONE.exec(text);
  return {
    ...base,
    intents,
    day,
    slot,
    ...hours,
    rtoReason,
    ...(address ? { address } : {}),
    ...(phone ? { altPhone: phone[1]! + phone[2]! } : {}),
    confidence: intents.length === 1 && !unsure && intents[0] !== 'unclear' ? 'high' : 'low',
  };
}
