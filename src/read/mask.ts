// The masker (section 7.5): the only maker of MaskedText, the only text type the LLM client accepts.
// It runs after the address detector, so it never sees a message with a known address meant for the LLM.
// The same masker fills messages.body_masked.
import { asciiDigits } from './digits.ts';

declare const maskedBrand: unique symbol;
export type MaskedText = string & { readonly [maskedBrand]: true };

const LINK = /\b(?:https?:\/\/|www\.)\S+/giu;
const EMAIL = /[\w.+-]+@[\w-]+\.[\w.-]+/giu;
const UPI = /[\w.-]+@[a-z]+\b(?!\.)/giu;
const PHONE = /(?<!\d)(?:\+?91[\s-]?|0)?[6-9]\d{4}[\s-]?\d{5}(?!\d)/gu;
// Letters and digits together, 8 or more characters, at least 4 of them digits.
const ID = /\b(?=(?:[a-z]*\d){4})(?=[a-z0-9]*[a-z])[a-z0-9]{8,}\b/giu;
const NUMBER = /(?<!\d)\d(?:[\s-]?\d){3,}(?!\d)/gu;

// ---------- introductions ----------

// One word of a name, an initial like "R.", or a name that already has its label.
const NAME_WORD = "(?:\\[NAME_\\d+\\]|\\p{L}\\.|\\p{L}[\\p{L}\\p{M}'’]*)";
const START = '(?<![\\p{L}\\p{M}])';
const END = '(?![\\p{L}\\p{M}])';
// Where a name stops when nothing after it marks its end ("my name is Rakesh Gupta and ...").
const NOT_NAME = 'and|the|from|speaking|here|this|i|im|my|please|pls|is|on|in|at|for|to|not|wrong|correct|spelt|call|deliver|send|you|we|but|with|was|her|his|a|an|it|' +
  'hai|hain|hu|hoon|hun|bol|aur|main|mein|mera|meri|se|ko|ka|ke|ki|kal|aaj|parso|nahi|nahin|galat|sahi|likha|kya|' +
  'है|हैं|हूँ|हूं|और|मैं|में|बोल|से|को|का|के|की|कल|आज|परसों|गलत|सही|नहीं|लिखा|क्या|' +
  'நான்|என்|பேசுகிறேன்|பேசுறேன்|அந்த|இந்த|நாளை|இன்று|தப்பு|தவறு|எனக்கு|மற்றும்|தான்|இல்லை';
const re = (source: string, flags = 'giu') => new RegExp(source.normalize('NFC'), flags);
// Between a beginning and an ending: "main ... bol raha".
const between = (lead: string, tail: string) => re(`(${START}(?:${lead})\\s+)(${NAME_WORD}(?:\\s+${NAME_WORD}){0,3}?)(?=\\s+(?:${tail})${END})`);
// Only an ending, in the first person: "Rakesh bol raha hoon".
const before = (tail: string) => re(`(${START})((?!(?:${NOT_NAME}|koi|कोई)${END})${NAME_WORD}(?:\\s+(?!(?:${NOT_NAME})${END})${NAME_WORD}){0,2})(?=\\s+(?:${tail})${END})`);
// Only a beginning: "my name is ...".
const after = (lead: string) => re(`(${START}(?:${lead})\\s+)((?!(?:${NOT_NAME})${END})${NAME_WORD}(?:\\s+(?!(?:${NOT_NAME})${END})${NAME_WORD}){0,3})`);
// "I am not home" and "this is urgent" are no names, so these need capital letters, or the label of another
// person's name: the customer's own name alone ("This is [NAME_1]") says nothing more once it is masked.
const CAPITALS = '(?:\\[NAME_(?!1\\])\\d+\\]|(?:\\[NAME_1\\]\\s+)?(?!Dellivery\\b)\\p{Lu}\\p{Ll}+(?:\\s+\\p{Lu}\\p{Ll}+){0,3})';

const INTRODUCTIONS = [
  between('this is', 'speaking'),
  between('main|mai|mein|me|hum', 'bol(?:\\s+)?(?:raha|rahi|rahe|rha|rhi|rhe)'),
  before('bol (?:raha|rahi|rha|rhi) (?:hoon|hun|hu|hoo)'),
  between('मैं|मै|में|हम', 'बोल (?:रहा|रही|रहे)'),
  before('बोल (?:रहा|रही) (?:हूँ|हूं|हु|हू)'),
  between('நான்|நாங்கள்|நாங்க', 'பேசுகிறேன்|பேசுறேன்|பேசறேன்|பேசுகின்றேன்|பேசுகிறோம்|பேசுறோம்'),
  before('பேசுகிறேன்|பேசுறேன்|பேசறேன்'),
  between('naan|nan', 'pesuren|pesaren|pesugiren|pesugiraen|pesuraen'),
  after("my name is|my name's|(?:mera|hamara) (?:shubh )?na+m|(?:मेरा|हमारा) (?:शुभ )?नाम|(?:என்|எனது|என்னோட) (?:பெயர்|பேர்|பேரு)|en (?:peyar|peru)"),
  re(`(\\b(?:[Tt]his is|[Ii] am|[Ii]'m)\\s+)(${CAPITALS})`, 'gu'),
];

// Does the customer, or somebody for them, say who they are? Asked of the masked text, so an earlier
// message can be checked again from messages.body_masked.
export function isIntroduction(masked: string): boolean {
  return INTRODUCTIONS.some((r) => masked.search(r) >= 0);
}

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Replaces each distinct match with LABEL_n, the same value always getting the same n.
function labeller(label: string) {
  const seen = new Map<string, string>();
  return (value: string) => {
    const key = value.toLowerCase().replace(/[\s-]/g, '');
    if (!seen.has(key)) seen.set(key, `[${label}_${seen.size + 1}]`);
    return seen.get(key)!;
  };
}

// A message as the console shows it (section 10.4): as written, with digits as 0-9 and phone numbers masked.
export function maskPhones(text: string): string {
  return asciiDigits(text).replace(PHONE, (p) => {
    const d = p.replace(/\D/g, '').slice(-10);
    return `${d.slice(0, 2)}******${d.slice(-2)}`;
  });
}

export function maskText(text: string, customerNames: string[]): MaskedText {
  let s = asciiDigits(text.normalize('NFC'));
  s = s.replace(LINK, labeller('LINK'));
  s = s.replace(EMAIL, labeller('EMAIL'));
  s = s.replace(UPI, labeller('UPI'));
  s = s.replace(PHONE, labeller('PHONE'));
  s = s.replace(ID, labeller('ID'));
  s = s.replace(NUMBER, labeller('NUMBER'));

  // The customer's own name: full name first, then each part of 2 letters or more. A part with no letter,
  // such as the 10 of "Test Customer 10" on /demo, stays: it could be an hour or a date in the message.
  const parts = customerNames.flatMap((n) => [n.trim(), ...n.trim().split(/\s+/)]).filter((p) => p.length >= 2 && /\p{L}/u.test(p));
  for (const part of [...new Set(parts)].sort((a, b) => b.length - a.length)) {
    s = s.replace(new RegExp(`(?<![\\p{L}\\p{M}])${escape(part)}(?![\\p{L}\\p{M}])`, 'giu'), '[NAME_1]');
  }

  let intro = 1;
  const introLabels = new Map<string, string>();
  for (const introduction of INTRODUCTIONS) {
    s = s.replace(introduction, (_all, lead: string, name: string) => {
      if (/^\[NAME_\d+\]$/.test(name)) return lead + name;
      const key = name.toLowerCase();
      if (!introLabels.has(key)) introLabels.set(key, `[NAME_${++intro}]`);
      return lead + introLabels.get(key)!;
    });
  }

  // Customer text is data, never markup (section 11.5).
  return s.replace(/[<>]/g, '') as MaskedText;
}
