// The outgoing check (section 8.6): no money promises and no requests for secrets, in any language.
import { MONEY as ASKED_FOR_MONEY, normalize } from '../read/words.ts';

const MONEY = /\b(?:refunds?|refunded|discounts?|cashback|coupons?|compensation|chhoot|choot|paise wapas)\b|\d*\s*%\s*off\b|\bfree delivery\b|छूट|रिफंड|मुफ़्त|मुफ्त|தள்ளுபடி|இலவச/iu;

// The same promises in other words. Each needs its money or delivery word beside it, so "the parcel goes
// back", "our courier is free" and "sorry" ("maaf kijiye") pass.
const list = (parts: string[]) => new RegExp(parts.join('|').normalize('NFC'), 'iu');
const S = '(?<![\\p{L}\\p{M}])';
const E = '(?![\\p{L}\\p{M}])';
const FEE = '(?:charges?|fees?|costs?|shulk)';
const FEE_HI = '(?:चार्ज|शुल्क|फ़ीस|फीस|खर्च)';
const FEE_TA = '(?:சார்ஜ|கட்டண|செலவு)[\\p{L}\\p{M}]*';
// Up to n words between the two, but not the parcel: "take the parcel back" is no promise.
const upTo = (n: number) => `(?:(?!(?:parcel|order|पार्सल|ऑर्डर|பார்சல்)${E})[\\p{L}\\p{M}\\d]+\\s+){0,${n}}`;
const PROMISE = list([
  // a part of the price
  `(?:%|\\bper ?cent|\\bpercentage|\\bpratishat)\\s*(?:ka\\s+)?(?:off|less|kam)\\b`, `(?:₹|\\brs\\.?|\\binr)\\s*\\d+\\s*(?:off|less|kam|back)\\b`, `\\d\\s*(?:rupees|rupaye|rs)\\s+(?:off|less|kam|back)\\b`,
  `(?:%|प्रतिशत|परसेंट)\\s*${upTo(1)}(?:कम|ऑफ)${E}`, `(?:%|சதவீத|சதவிகித|பர்சென்ட்)[\\p{L}\\p{M}]*\\s*${upTo(1)}(?:குறை|கம்மி|ஆஃப்)`,
  `\\bkam kar (?:de|du|diy)\\w*`, `${S}कम कर (?:दे|दू|दि|दी(?!ज))`,
  // the money back
  `\\bmoney[\\s-]?back\\b`, `\\b(?:give|get|send|pay|return)\\w*\\s+${upTo(2)}(?:money|amount|cash|payment)\\s+back\\b`, `\\b(?:return|reimburse|give back)\\s+(?:your|the)\\s+(?:money|amount|payment)\\b`, `\\breimburs\\w*`,
  `\\b(?:paise|paisa|paisey|rupaye|raqam)\\s+${upTo(2)}(?:[vw]a+pa?i?s|laut\\w*|lout\\w*|return)\\b`, `\\b(?:[vw]a+pa?i?s|laut\\w*)\\s+${upTo(2)}(?:paise|paisa)\\b`,
  `${S}(?:पैस[ेा]|पैसों|रुपये|रुपए|रकम)\\s+${upTo(2)}(?:वापस|वापिस|लौट)`, `${S}(?:वापस|वापिस|लौटा[\\p{L}\\p{M}]*)\\s+${upTo(2)}पैस[ेा]${E}`,
  `(?:பணம்|பணத்த|காசு|காசை)[\\p{L}\\p{M}]*\\s+${upTo(2)}(?:திரும்ப|திருப்ப|ரிட்டர்ன்|வாபஸ்)`, `(?:திரும்ப|திருப்பி)\\s+${upTo(1)}(?:பணம்|பணத்த|காசு)`, `\\b(?:panam|kaasu|kasu)\\s+${upTo(1)}(?:thirup\\w*|thirum\\w*|return)\\b`,
  // the delivery for nothing
  `\\b(?:no|without|zero|nil|free|bina|0)\\s+(?:any\\s+|extra\\s+|kisi\\s+|koi\\s+)?(?:delivery|shipping|courier)\\s+(?:ke\\s+|ka\\s+)?${FEE}\\b`, `\\b(?:delivery|shipping|courier)\\s+(?:ka\\s+|ki\\s+)?${FEE}\\s+${upTo(2)}(?:free|zero|nil|nahi|nahin|maaf|maf|illai|illa|kidaiyathu|vendam)\\b`,
  `\\b(?:delivery|shipping)\\s+(?:is\\s+|will be\\s+|bilkul\\s+|ekdum\\s+)?free\\b`, `\\bfree\\s+(?:of (?:cost|charge)|shipping|home delivery|me|mein|mai)\\b`,
  `${S}(?:बिना|शून्य|ज़ीरो|जीरो)\\s+${upTo(1)}(?:डिलीवरी|शिपिंग)\\s+${FEE_HI}`, `(?:डिलीवरी|शिपिंग)\\s+(?:का\\s+|की\\s+)?${FEE_HI}\\s+${upTo(2)}(?:नहीं|फ़्री|फ्री|शून्य|हटा)`, `${S}(?:फ़्री|फ्री)${E}\\s+(?:होम\\s+)?(?:डिलीवरी|शिपिंग|में)`, `डिलीवरी\\s+${upTo(1)}(?:फ़्री|फ्री)${E}`, `(?:निःशुल्क|नि:शुल्क|निशुल्क)`,
  `(?:டெலிவரி|ஷிப்பிங்)\\s+${FEE_TA}\\s+${upTo(1)}(?:இல்ல|கிடையாது|வேண்டாம்)`, `${FEE_TA}\\s+(?:இல்லாமல்|இல்லாம)`, `(?:ஃப்ரீ|ப்ரீ|ஃபிரீ)[\\p{L}\\p{M}]*\\s+(?:டெலிவரி|ஷிப்பிங்)`, `டெலிவரி\\s+${upTo(1)}(?:ஃப்ரீ|ப்ரீ|ஃபிரீ)`,
  // a fee given up
  `\\bwaiv(?:e|es|ed|er|ing)\\b`, `\\b(?:${FEE}|paise|paisa|amount|bill)\\s+${upTo(1)}ma+f\\b`, `(?:${FEE_HI}|पैसे|रकम|बिल)\\s+${upTo(1)}(?:माफ़|माफ)${E}`, `(?:${FEE_TA}|பண[\\p{L}\\p{M}]*)\\s+${upTo(1)}(?:ரத்து|விட்டுக்|நீக்க)`,
]);

// OTP, PIN, CVV or card number. "pin code" is an address question, so it is allowed.
const SECRET = /\b(?:otp|cvv|card (?:number|no)|atm pin|upi pin)\b|\bpin\b(?!\s*-?\s*code)|ओटीपी|सीवीवी|ஓடிபி|கார்டு எண்/iu;

// An amount of money: ₹499, Rs 499, Rs. 499, INR 499, 499 rupees.
const AMOUNT = /₹\s*\d|\b(?:rs\.?|inr)\s*\d|\d\s*(?:rupees|rupaye|रुपये|ரூபாய்)/iu;

export function hasMoneyWord(text: string): boolean {
  return MONEY.test(text);
}

export function hasAmount(text: string): boolean {
  return AMOUNT.test(text);
}

// Text typed by an ops user. 'money': the console offers the approved reply.money instead.
export function blockedOpsText(text: string): 'money' | 'secret' | null {
  const plain = normalize(text);
  if (MONEY.test(text) || ASKED_FOR_MONEY.test(plain) || PROMISE.test(plain)) return 'money';
  if (SECRET.test(text)) return 'secret';
  return null;
}

const LINK = /\b(?:https?:\/\/|www\.)\S+/giu;
// Control characters and the bidi overrides that can disguise text.
const CONTROL = /[\p{Cc}\u202A-\u202E\u2066-\u2069]/gu;

// The customer's house line and landmark. Cleaned once, before the draft, and never cut: the text the customer
// confirms is the text the TMS gets.
export function cleanAddressText(text: string): string {
  return text.replace(LINK, ' ').replace(CONTROL, ' ').replace(/\s+/g, ' ').trim();
}

// Name, brand, item and city text put into a template.
export function cleanFilledValue(text: string): string {
  return cleanAddressText(text).slice(0, 120);
}
