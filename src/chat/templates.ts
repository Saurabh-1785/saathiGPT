// Every text a customer sees comes from here (rule 4). The texts are in template-text.ts.
import { addDays } from '../clock.ts';
import type { Slot } from '../rules/dates.ts';
import { cityIn } from '../read/words.ts';
import { cleanFilledValue } from '../rules/outgoing.ts';
import { PAGE_TEXT } from './page-text.ts';
import { ADDRESS_PROBLEM, MULTI_LINE, PARTS, TEXT } from './template-text.ts';

export { ADDRESS_PROBLEM, MULTI_LINE, PAGE_TEXT, PARTS, TEXT };

export const LANGS = ['en', 'hinglish', 'hi', 'ta'] as const;
export type Lang = (typeof LANGS)[number];
export type TemplateKey = keyof typeof TEXT;
export type Tone = 'friendly' | 'formal';
export type Vars = Record<string, string>;

// Values that come from the shipment, not from us (section 8.6). The house line and the landmark are cleaned
// before they enter the draft (proposals.ts) and shown exactly as they will be written.
const FILLED = new Set(['name', 'brand', 'item', 'city']);

export function placeholders(text: string): string[] {
  return [...new Set([...text.matchAll(/\{([a-z0-9_]+)\}/g)].map((m) => m[1]!))].sort();
}

// Brand tone `formal` changes only the greeting (section 6.2).
function greet(text: string, lang: Lang, tone: Tone): string {
  if (tone !== 'formal') return text;
  if (lang === 'hi') return text.replace(/^नमस्ते \{name\}/u, 'नमस्ते {name} जी');
  if (lang === 'en' || lang === 'hinglish') return text.replace(/^Hi \{name\}/, 'Dear {name}');
  return text;
}

// With no landmark ("none"), the landmark phrase is left out (section 6.5).
function dropEmptyLandmark(text: string, vars: Vars): string {
  if (vars.landmark !== '') return text;
  return text.replace(/,\s*(?:near )?\{landmark\}(?: ke paas| के पास| அருகில்)?/u, '');
}

// In Hindi and Tamil, {city} is written in that script when the address detector knows it.
function fill(text: string, vars: Vars, lang: Lang): string {
  return text.replace(/\{([a-z0-9_]+)\}/g, (_m, name: string) => {
    let value = vars[name];
    if (value === undefined) throw new Error(`template variable {${name}} is missing`);
    if (name === 'city' && (lang === 'hi' || lang === 'ta')) value = cityIn(value, lang);
    return FILLED.has(name) ? cleanFilledValue(value) : value;
  });
}

export function render(key: TemplateKey, lang: Lang, vars: Vars = {}, tone: Tone = 'friendly'): string {
  // {lines} puts each action on its own line; no spaces around the line breaks.
  return fill(dropEmptyLandmark(greet(TEXT[key][lang], lang, tone), vars), vars, lang).replace(/ *\n */g, '\n');
}

const sentencesOf = (text: string) => text.split(/(?<=[.।?])\s+/u);
const ONLINE = /online|ऑनलाइन|ஆன்லைன/iu;

// The first message. With prepaid off (section 8.11), open.cod drops the online payment sentence;
// that sentence also asked for the day, so the question of ask.day_slot takes its place. An unknown
// reason uses open.not_reachable without its second sentence (section 6.3).
export function renderOpening(
  key: TemplateKey,
  lang: Lang,
  vars: Vars,
  opts: { prepaid: boolean; unknownReason?: boolean; tone?: Tone },
): string {
  const parts = sentencesOf(render(key, lang, vars, opts.tone));
  if (key === 'open.not_reachable' && opts.unknownReason) return parts.filter((_s, i) => i !== 1).join(' ');
  if (key === 'open.cod' && !opts.prepaid) {
    const question = sentencesOf(render('ask.day_slot', lang)).slice(1).join(' ');
    return parts.map((s) => (ONLINE.test(s) ? question : s)).join(' ');
  }
  return parts.join(' ');
}

export function renderLine(line: keyof typeof MULTI_LINE, lang: Lang, vars: Vars): string {
  return fill(dropEmptyLandmark(MULTI_LINE[line][lang], vars), vars, lang);
}

export function partsText(parts: (keyof typeof PARTS)[], lang: Lang): string {
  const names = parts.map((p) => PARTS[p][lang]);
  const and = { en: ' and ', hinglish: ' aur ', hi: ' और ', ta: ', ' }[lang];
  return names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')}${and}${names.at(-1)}`;
}

// "Done." in front of the lines of done.multi.
export const DONE_WORD: Record<Lang, string> = { en: 'Done.', hinglish: 'Ho gaya.', hi: 'हो गया।', ta: 'முடிந்தது.' };

const SLOT_NAMES: Record<Lang, Record<Slot, string>> = {
  en: { morning: 'morning', afternoon: 'afternoon', evening: 'evening' },
  hinglish: { morning: 'subah', afternoon: 'dopahar', evening: 'shaam' },
  hi: { morning: 'सुबह', afternoon: 'दोपहर', evening: 'शाम' },
  ta: { morning: 'காலை', afternoon: 'மதியம்', evening: 'மாலை' },
};

export function slotName(slot: Slot, lang: Lang): string {
  return SLOT_NAMES[lang][slot];
}

const NEAR_DAYS: Record<Lang, [string, string, string]> = {
  en: ['today', 'tomorrow', 'day after tomorrow'],
  hinglish: ['aaj', 'kal', 'parso'],
  hi: ['आज', 'कल', 'परसों'],
  ta: ['இன்று', 'நாளை', 'நாளை மறுநாள்'],
};

function part(date: Date, locale: string, opts: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat(locale, { ...opts, timeZone: 'UTC' }).format(date);
}

// {day}: always the real date, with "kal" and the like in front for the next two days (section 6.2).
export function formatDay(date: string, today: string, lang: Lang): string {
  const d = new Date(`${date}T12:00:00Z`);
  const day = String(d.getUTCDate());
  const text =
    lang === 'hi' || lang === 'ta'
      ? `${part(d, `${lang}-IN`, { weekday: 'long' })} ${day} ${part(d, `${lang}-IN`, { month: 'long' })}`
      : `${part(d, 'en-GB', { weekday: 'short' })} ${day} ${part(d, 'en-GB', { month: 'short' })}`;
  const offset = [0, 1, 2].find((n) => addDays(today, n) === date);
  return offset === undefined ? text : `${NEAR_DAYS[lang][offset]}, ${text}`;
}
