// The local reader: word lists for day, slot, yes, no, money, refusal, prepaid and abuse in four
// languages (section 7.8). It handles every address message, and every message when the LLM is off.
import { detectAddress, isNewAddress, NONE_LANDMARK, parseAddress, type ParsedAddress, splitMessage } from './address.ts';
import { withoutNames } from './clauses.ts';
import { dropNegated } from './negation.ts';
import type { Intent, ReadResult } from './reader.ts';
import { type Day, firstSlot, readDay, readHours } from './when.ts';
import * as W from './words.ts';

const PHONE = /(?<!\d)(?:\+?91[\s-]?|0)?([6-9]\d{4})[\s-]?(\d{5})(?!\d)/u;

// ---------- language ----------

function language(text: string): ReadResult['language'] {
  if (/[\u0B80-\u0BFF]/u.test(text)) return 'ta';
  if (/[\u0900-\u097F]/u.test(text)) return 'hi';
  if (!/\p{L}/u.test(text)) return 'unclear';
  return W.HINGLISH.test(text) ? 'hinglish' : 'en';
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
  // A time or day the customer says no to is taken out first ("raat ko mat aana").
  const { text: asked, rejected, weakDays } = dropNegated(withoutNames(address ? splitMessage(text).request : text));
  const { day: foundDay, clause, unsure } = readDay(asked, weakDays);
  const slotText = clause?.text ?? asked;
  const namedSlot = firstSlot(slotText) ?? firstSlot(asked);
  const anyPhrase = W.ANY_DAY.test(asked) || W.ANY_TIME.test(asked);
  let day: Day = foundDay;
  let slot: ReadResult['slot'] = namedSlot ?? 'none';
  if (anyPhrase && day.type !== 'none' && day.type !== 'any' && !namedSlot) slot = 'any';
  else if (W.ANY_DAY.test(asked) && day.type === 'none') day = { type: 'any' };
  // "Any time, but not at night" does not say which time, so it is asked for.
  if (slot === 'any' && rejected.some((r) => r.slot)) slot = 'none';
  if (day.type === 'any' && rejected.some((r) => r.day)) day = { type: 'none' };
  const hours = readHours(asked, namedSlot);

  const asksDelivery = day.type !== 'none' || slot !== 'none' || hours.hourFrom !== undefined || hours.hourTo !== undefined || rejected.length > 0 || W.DELIVERY_VERB.test(asked);
  const intents: Intent[] = [];
  let rtoReason: ReadResult['rtoReason'] = 'none';
  const lower = text.toLowerCase();
  if (W.YES_START.test(text)) intents.push('confirm_yes');
  if (W.MONEY.test(lower)) intents.push('ask_money');
  if (W.NOT_ORDERED.test(lower)) {
    intents.push('refuse');
    rtoReason = 'not_ordered';
  } else if (W.DOES_NOT_WANT.test(address ? lower : asked.toLowerCase()) || (W.SOFT_REFUSAL.test(lower) && !asksDelivery)) {
    intents.push('refuse');
    rtoReason = 'does_not_want';
  }
  if (W.PAY_ONLINE.test(lower) && !W.NO_ONLINE.test(lower)) intents.push('pay_online');
  const verb = W.DELIVERY_VERB.test(asked);
  const today = day.type === 'offset' && day.offsetDays === 0;
  const wantsDay = (day.type !== 'none' && !today) || (today && (verb || isBareWhen(asked))) || day.type === 'now';
  if (wantsDay || slot !== 'none' || hours.hourFrom !== undefined || hours.hourTo !== undefined) intents.push('reschedule');
  // Only a refused time: the customer still wants the parcel, so the bot asks for the time.
  else if (rejected.length > 0 && !intents.includes('refuse')) intents.push('reschedule');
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
    ...(rejected.length ? { rejected } : {}),
    rtoReason,
    ...(address ? { address } : {}),
    ...(phone ? { altPhone: phone[1]! + phone[2]! } : {}),
    confidence: intents.length === 1 && !unsure && intents[0] !== 'unclear' ? 'high' : 'low',
  };
}
