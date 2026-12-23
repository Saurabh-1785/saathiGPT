// Choosing the language (section 6.1).
import type { Lang } from './templates.ts';
import { HINGLISH, normalize, word } from '../read/words.ts';

const HINDI_FIRST = new Set(['mumbai', 'delhi', 'jaipur', 'lucknow', 'patna']);
const TAMIL_FIRST = new Set(['chennai', 'coimbatore']);

const allowed = (lang: Lang, brandLangs: string[]): Lang => (brandLangs.includes(lang) ? lang : 'en');

// The first message: the NDR's language, or by city when it has none. Two entries: one message
// with the first language, then English.
export function openingLanguages(preferred: 'en' | 'hi' | 'ta' | null, city: string, brandLangs: string[]): Lang[] {
  if (preferred) return [allowed(preferred, brandLangs)];
  const c = city.trim().toLowerCase();
  const first: Lang | null = HINDI_FIRST.has(c) ? 'hi' : TAMIL_FIRST.has(c) ? 'ta' : null;
  return first && brandLangs.includes(first) ? [first, 'en'] : ['en'];
}

// Words that carry no language: "ok", "yes", "STOP", numbers, and our own MESSAGES and PARCEL.
const NO_SIGNAL = /^(?:ok(?:ay)?|okk|k|yes|no|stop|messages?|parcel|thanks|thank you|\d[\d\s]*)$/iu;
const TAMIL_ROMAN = word('naalai|naalaikku|nalaikku|kaalai|kalai|maalai|madhiyam|saayangaalam|sayangalam|aama|aamaam|illai|vendam|anuppunga|anuppu|seri|sari|enna|ungal|vanakkam');

// Later messages follow the customer's last message.
export function replyLanguage(
  raw: string,
  current: Lang,
  brandLangs: string[],
  opts: { llmLanguage?: 'en' | 'hinglish' | 'hi' | 'ta' | 'other' | 'unclear'; addressOnly?: boolean } = {},
): Lang {
  const text = normalize(raw).replace(/[.,!?।]/gu, '').trim();
  if (!text || NO_SIGNAL.test(text) || opts.addressOnly) return current;

  const letters = [...text].filter((ch) => /\p{L}/u.test(ch));
  const tamil = letters.filter((ch) => /[\u0B80-\u0BFF]/u.test(ch)).length;
  const hindi = letters.filter((ch) => /[\u0900-\u097F]/u.test(ch)).length;
  const latin = letters.filter((ch) => /[a-z]/iu.test(ch)).length;
  if (tamil * 2 > letters.length) return allowed('ta', brandLangs);
  if (hindi * 2 > letters.length) return allowed('hi', brandLangs);
  if (latin * 2 <= letters.length) return 'en'; // another script: English, and unclear

  if (TAMIL_ROMAN.test(text)) return allowed('ta', brandLangs);
  const label = opts.llmLanguage;
  if (label === 'en' || label === 'hinglish') return allowed(label, brandLangs);
  if (label === 'other') return 'en';
  return allowed(HINGLISH.test(text) ? 'hinglish' : 'en', brandLangs);
}
