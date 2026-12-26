// Digits of every script become 0-9 before anything is masked, so a phone number in Hindi, Tamil or
// full-width digits is found like any other.

// Every decimal digit outside 0-9, and the superscript, subscript and circled ones.
const OTHER_DIGIT = /(?![0-9])[\p{Nd}\p{No}]/gu;
const ANY_DIGIT = /\p{Nd}/u;
// What can stand between two digits unseen: the parts of a keycap emoji, and zero-width characters.
const UNSEEN = /(?<=\d)[\ufe0f\u20e3\u200b-\u200d\u2060\ufeff]+/gu;

// Unicode keeps the digits 0 to 9 of a script side by side, so the place in that row is the value.
function valueOf(digit: string): string {
  const plain = digit.normalize('NFKC');
  if (/^\d$/.test(plain)) return plain;
  if (!ANY_DIGIT.test(digit)) return digit; // ½, or a circled 12
  const code = digit.codePointAt(0)!;
  let first = code;
  while (ANY_DIGIT.test(String.fromCodePoint(first - 1))) first--;
  return String((code - first) % 10);
}

export function asciiDigits(text: string): string {
  return text.replace(OTHER_DIGIT, valueOf).replace(UNSEEN, '');
}
