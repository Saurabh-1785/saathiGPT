// The outgoing check (section 8.6): no money promises and no requests for secrets, in any language.

const MONEY = /\b(?:refunds?|refunded|discounts?|cashback|coupons?|compensation|chhoot|choot|paise wapas)\b|\d*\s*%\s*off\b|\bfree delivery\b|छूट|रिफंड|मुफ़्त|मुफ्त|தள்ளுபடி|இலவச/iu;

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
  if (MONEY.test(text)) return 'money';
  if (SECRET.test(text)) return 'secret';
  return null;
}

const LINK = /\b(?:https?:\/\/|www\.)\S+/giu;
// Control characters and the bidi overrides that can disguise text.
const CONTROL = /[\p{Cc}\u202A-\u202E\u2066-\u2069]/gu;

// Item, brand and address text put into a template.
export function cleanFilledValue(text: string): string {
  return text.replace(LINK, ' ').replace(CONTROL, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
}
