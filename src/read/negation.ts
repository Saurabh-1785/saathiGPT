// A time or day the customer says no to: "raat ko mat aana", "don't come in the evening" (section 8.2).
// Each part of the message is searched for a "no" and for the days and times that belong to it. Those are
// blanked out, so the readers of days and times never see them, and are reported as refused.
//
// Which ones belong to a "no" depends on the language:
//   Hinglish, Hindi and Tamil say the time first:  "raat ko mat aana", "இரவு வர வேண்டாம்"
//   English says it after:                         "don't come in the evening", "not tomorrow"
//   A short no stands right behind it:             "kal nahi", "evening is not possible"
// If there is nothing on that side, the other side is tried ("mat aana raat ko").
import { slotFromTime } from '../rules/dates.ts';
import type { Rejected } from './reader.ts';
import { clauses, type Day, daysIn, firstSlot, HOURS, isPast, readHours } from './when.ts';
import * as W from './words.ts';

// `weakDays`: where a day stands of which only the time was refused ("kal subah nahi").
export type Negated = { text: string; rejected: Rejected[]; weakDays: number[] };

type Item = { at: number; end: number; day?: Day };
// 'order': "mat aana". 'fact': "kal nahi", which can also be about the past ("subah nahi aaya").
type No = { at: number; end: number; items: Item[]; about: 'order' | 'fact' };

const all = (re: RegExp) => new RegExp(re.source, 'giu');
const find = (re: RegExp, text: string) => [...text.matchAll(re)].map((m) => ({ at: m.index!, end: m.index! + m[0].length }));

// ---------- the words that say no ----------

const NOT_THIS = '(?<!(?:late|der|deri|cancel|return|wapas|miss) )';
const THING = '(?:(?:parcel|order|saman|delivery|deliver|call|phone|le|पार्सल|ऑर्डर|डिलीवरी|डिलीवर|कॉल|फोन|फ़ोन|ले) )*';
// "mat aana", "nahi bhejna", "வர வேண்டாம்": the time stands before it.
const AFTER_TIME = all(W.word([
  `${NOT_THIS}(?:mat|na) ${THING}(?:aana|aao|aaiye|aaiyega|aaye|aa ?jana|aa ?jao|bhej(?:o|na|iye|iyega)?|bhijwa(?:o|na|iye)|laana|lana|laao|lao|de(?:na)?|do|kar(?:o|na|iye|iyega)?|kijiye(?:ga)?)`,
  `nah?in? ${THING}(?:aana|aao|bhejo|bhejna|bhejiye|laana|lana)`,
  `(?:मत|न) ${THING}(?:आना|आओ|आइए|आइये|आइएगा|आएं|आएँ|आ जाना|भेजो|भेजना|भेजें|भेजिए|भेजिये|भेजिएगा|लाना|लाओ|करो|करना|करें|कीजिए|कीजिएगा|देना)`,
  `नहीं ${THING}(?:आना|भेजना|लाना)`,
  '(?:வர|அனுப்ப|கொண்டு ?வர|எடுத்து ?வர|டெலிவரி (?:செய்ய|பண்ண)|கால் பண்ண|அழைக்க|கூப்பிட) ?(?:வேண்டாம்|வேணாம்|கூடாது)',
  '(?:கொண்டு ?|எடுத்து ?)?(?:வரா|அனுப்பா|பண்ணா|செய்யா|அழைக்கா|கொடுக்கா)(?:தீ|தே)\\S*',
  '(?:vara|anuppa|kondu ?vara|(?:call|deliver|delivery) panna) ?(?:vendaa?m|venaa?m)', '(?:varaa?|anupp?aa?|pannaa?)(?:th|dh)(?:ee|i|e)\\w*',
  'nahi rahunga|nahi rahungi|nahi hoon(?:ga|gi)?|ghar pe nahi rah\\w*|नहीं रहूँगा|नहीं रहूंगी|नहीं रहूँगी|नहीं रहूंगा|இருக்க மாட்டேன்',
].join('|').normalize('NFC')));

// "don't come", "can't take it": the time stands after it.
const BEFORE_TIME = all(W.word(
  "(?:do not|don't|dont|never|cannot|can't|can not|won't|will not)(?: be able to)? (?:come|deliver|send|bring|ship|visit|call|ring|phone|disturb|try|attempt|do|make|take|accept|receive|collect|pick)",
));
// "I am not home": it can stand on either side, so both are refused.
const NOT_HOME_EN = all(W.word("not (?:be )?(?:at )?(?:there|home|available)|won't be (?:at )?(?:there|home|available)"));
// "not in the evening", "except mornings", "I don't want it tomorrow": the time follows at once.
const RIGHT_BEFORE_TIME = all(/(?<![\p{L}\p{M}])(?:not|except|avoid|other than|apart from|(?:do not|don't|dont) (?:want|need)(?: (?:it|this|delivery|the parcel))?)(?: (?:in|on|at|by|the|this|for|during|around))*\s+/iu);
// "kal nahi", "evening is not possible": it stands right behind the time.
const RIGHT_AFTER_TIME = all(W.word(
  "(?:nahi|nahin|nhi|mat|no|not|won't|isn't|doesn't|does not|don't|(?:ke )?alawa|chh?od ?(?:ke|kar)|नहीं|नही|मत|के अलावा|छोड़ ?कर|இல்லை|வேண்டாம்|வேணாம்|தவிர|illai|vendaa?m|venaa?m)(?! (?:an? )?(?:problem|prob|issue|worr\\w*|doubt|later))".normalize('NFC'),
));

// Small words between a time and its no, and between two times.
const SMALL = '(?:ko|mein|me|ke|ka|time|samay|tak|toh?|bhi|hi|is|will|be|slot|possible|theek|thik|sahi|free|available|को|में|के|का|समय|तक|तो|भी|ही|ठीक|la|ku|நேரம்|நேரத்தில்|க்கு)';
const ONLY_SMALL = new RegExp(`^\\s*(?:${SMALL}\\s+)*(?:${SMALL})?\\s*$`, 'iu');
const LINK = /^\s*(?:(?:ko|mein|me|ke|in|on|at|by|the|को|में|के)\s+)*$/iu;
const OR_LINK = /^\s*(?:(?:ko|mein|me|को|में)\s+)?(?:ya|or|aur|and|या|और|அல்லது)\s+(?:(?:in|on|at|by|the)\s+)*$/iu;

// A new wish starts or ends here: the no does not reach over it.
const EDGE = all(W.word(
  'come|deliver|send|bring|but|instead|rather|only|aana|aao|aa ?jao|aa ?jana|aaiye|bhej\\w*|laana|lana|lekin|magar|(?:is|are) (?:fine|ok|okay|good)|theek hai|thik hai|chalega|आना|आओ|आइए|भेज\\S*|लाना|लेकिन|मगर|ठीक है|வாருங்கள்|வாங்க|அனுப்புங்கள்|vaanga|vanga|anuppunga',
));
const NOW_WORD = all(W.word('abhi|right now|now|अभी|இப்போது|இப்போ'));

// ---------- days and times ----------

function itemsIn(clause: string): Item[] {
  const days: Item[] = daysIn(clause).map(({ day, at, end }) => ({ day, at, end }));
  const free = (x: Item, taken: Item[]) => taken.every((t) => x.end <= t.at || x.at >= t.end);
  const items = [...days];
  for (const x of [...W.SLOT_WORDS.map(([, re]) => re), ...HOURS].flatMap((re) => find(all(re), clause))) if (free(x, items)) items.push(x);
  return items.sort((a, b) => a.at - b.at);
}

// Do two neighbours belong together? A day and a time do ("kal subah"), and so do a part of the day
// and its hour ("subah 10 baje"); two days or two parts of the day only with "or" between them.
function together(clause: string, a: Item, b: Item): boolean {
  const gap = clause.slice(a.end, b.at);
  if (OR_LINK.test(gap)) return true;
  if (!LINK.test(gap)) return false;
  if (a.day || b.day) return !(a.day && b.day);
  return firstSlot(clause.slice(a.at, a.end)) === null || firstSlot(clause.slice(b.at, b.end)) === null;
}

// The last of `items` and what belongs to it, going left. "parso subah kal nahi": subah belongs to parso.
function groupLeft(clause: string, items: Item[]): Item[] {
  const group = items.slice(-1);
  for (let i = items.length - 2; i >= 0 && together(clause, items[i]!, group[0]!); i--) {
    const hasOwnDay = !items[i]!.day && group[0]!.day && items[i - 1]?.day && together(clause, items[i - 1]!, items[i]!);
    if (hasOwnDay) break;
    group.unshift(items[i]!);
  }
  return group;
}

function groupRight(clause: string, items: Item[]): Item[] {
  const group = items.slice(0, 1);
  for (let i = 1; i < items.length && together(clause, group.at(-1)!, items[i]!); i++) group.push(items[i]!);
  return group;
}

// ---------- which "no" takes which time ----------

function findNos(clause: string, items: Item[]): No[] {
  const edges = find(EDGE, clause);
  const left = (at: number) => {
    const from = Math.max(0, ...edges.filter((e) => e.end <= at).map((e) => e.end));
    return groupLeft(clause, items.filter((x) => x.at >= from && x.end <= at));
  };
  const right = (from: number) => {
    const to = Math.min(clause.length, ...edges.filter((e) => e.at >= from).map((e) => e.at));
    return groupRight(clause, items.filter((x) => x.at >= from && x.end <= to));
  };
  const nos: No[] = [];
  const add = (about: No['about'], at: number, end: number, ...choices: Item[][]) => {
    const group = choices.find((c) => c.length > 0);
    if (group && !nos.some((n) => at < n.end && end > n.at)) nos.push({ at, end, items: group, about });
  };
  // "abhi mat bhejo", "don't send now"
  const now = (at: number, end: number): Item[] =>
    find(NOW_WORD, clause).filter((n) => ONLY_SMALL.test(n.at < at ? clause.slice(n.end, at) : clause.slice(end, n.at))).map((n) => ({ ...n, day: { type: 'now' } }));

  for (const { at, end } of find(AFTER_TIME, clause)) add('order', at, end, left(at), now(at, end), right(end));
  for (const { at, end } of find(BEFORE_TIME, clause)) add('order', at, end, now(at, end), right(end), left(at));
  for (const { at, end } of find(NOT_HOME_EN, clause)) add('order', at, end, [...left(at), ...right(end)]);
  for (const { at, end } of find(RIGHT_BEFORE_TIME, clause)) if (items.some((x) => x.at === end)) add('order', at, end, right(end));
  for (const { at, end } of find(RIGHT_AFTER_TIME, clause)) {
    const last = items.findLast((x) => x.end <= at);
    if (last && ONLY_SMALL.test(clause.slice(last.end, at))) add('fact', at, end, left(at));
  }
  return nos;
}

// ---------- the message ----------

function slotOf(part: string): Rejected['slot'] {
  const word = firstSlot(part);
  const slot = word ?? slotFromTime({ slot: 'none', ...readHours(part, null) });
  return slot === 'any' || slot === 'unclear' || slot === null ? undefined : slot;
}

function refused(clause: string, items: Item[]): Rejected[] {
  const days = items.filter((x) => x.day);
  const times = items.filter((x) => !x.day);
  if (times.length === 0) return days.map((x) => ({ day: x.day! }));
  const slots = [...new Set(times.map((x) => slotOf(clause.slice(x.at, x.end))))];
  return slots.flatMap((slot): Rejected[] => {
    if (days.length) return days.map((x) => ({ day: x.day!, ...(slot ? { slot } : {}) }));
    return slot ? [{ slot }] : [];
  });
}

const blank = (text: string, x: { at: number; end: number }) => text.slice(0, x.at) + ' '.repeat(x.end - x.at) + text.slice(x.end);

export function dropNegated(message: string): Negated {
  let text = message;
  const rejected: Rejected[] = [];
  const weakDays: number[] = [];
  for (const { text: clause, at } of clauses(message)) {
    const inText = (x: { at: number; end: number }) => ({ at: at + x.at, end: at + x.end });
    for (const no of findNos(clause, itemsIn(clause))) {
      // "subah koi nahi aaya" tells what happened: that time is no wish, but it is not refused either.
      if (!(no.about === 'fact' && isPast(clause))) rejected.push(...refused(clause, no.items));
      const hasTime = no.items.some((x) => !x.day);
      for (const x of no.items) {
        if (x.day && hasTime) weakDays.push(at + x.at);
        else text = blank(text, inText(x));
      }
      text = blank(text, inText(no));
    }
  }
  return { text, rejected, weakDays };
}
