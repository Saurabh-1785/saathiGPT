// The masker (section 7.5): the only maker of MaskedText, the only text type the LLM client accepts.
// It runs after the address detector, so it never sees a message with a known address meant for the LLM.
// The same masker fills messages.body_masked.

declare const maskedBrand: unique symbol;
export type MaskedText = string & { readonly [maskedBrand]: true };

const LINK = /\b(?:https?:\/\/|www\.)\S+/giu;
const EMAIL = /[\w.+-]+@[\w-]+\.[\w.-]+/giu;
const UPI = /[\w.-]+@[a-z]+\b(?!\.)/giu;
const PHONE = /(?<!\d)(?:\+?91[\s-]?|0)?[6-9]\d{4}[\s-]?\d{5}(?!\d)/gu;
// Letters and digits together, 8 or more characters, at least 4 of them digits.
const ID = /\b(?=(?:[a-z]*\d){4})(?=[a-z0-9]*[a-z])[a-z0-9]{8,}\b/giu;
const NUMBER = /(?<!\d)\d(?:[\s-]?\d){3,}(?!\d)/gu;
// "I am" needs a capital letter after it, so "I am not home" stays.
const INTRODUCTIONS = [
  /(\bmy name is\s+)(\p{L}+)/giu,
  /(\bI am\s+|\bI'm\s+)(\p{Lu}\p{Ll}+)/gu,
  /(\bmera naam\s+)(\p{L}+)/giu,
  /(\bmain\s+)(\p{L}+)(?=\s+bol\s+(?:raha|rahi))/giu,
  /(मेरा नाम\s+)([\p{L}\p{M}]+)/gu,
  /(என் பெயர்\s+)([\p{L}\p{M}]+)/gu,
];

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

// A message as the console shows it (section 10.4): everything as written, only phone numbers masked.
export function maskPhones(text: string): string {
  return text.replace(PHONE, (p) => {
    const d = p.replace(/\D/g, '').slice(-10);
    return `${d.slice(0, 2)}******${d.slice(-2)}`;
  });
}

export function maskText(text: string, customerNames: string[]): MaskedText {
  let s = text.normalize('NFC');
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
  for (const re of INTRODUCTIONS) {
    s = s.replace(re, (_all, lead: string, name: string) => {
      if (name.startsWith('[')) return lead + name;
      const key = name.toLowerCase();
      if (!introLabels.has(key)) introLabels.set(key, `[NAME_${++intro}]`);
      return lead + introLabels.get(key)!;
    });
  }

  // Customer text is data, never markup (section 11.5).
  return s.replace(/[<>]/g, '') as MaskedText;
}
