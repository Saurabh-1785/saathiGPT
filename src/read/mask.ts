// The masker (section 7.5): the only maker of MaskedText, the only text type the LLM client accepts.
// It runs after the address detector, so it never sees a message with a known address meant for the LLM.
// The same masker fills messages.body_masked.
import { asciiDigits } from './digits.ts';

declare const maskedBrand: unique symbol;
export type MaskedText = string & { readonly [maskedBrand]: true };

const LINK = /\b(?:https?:\/\/|www\.)\S+/giu;
const EMAIL = /[\w.+-]+@[\w-]+\.[\w.-]+/giu;
const UPI = /[\w.-]+@[a-z]+\b(?!\.)/giu;
// "98123 45678", or dots, spaces or dashes between single digits: "9.8.1.2.3.4.5.6.7.8".
const GAP = '[\\s.\\-\u2010-\u2015]{1,3}';
const PHONE = new RegExp(`(?<!\\d)(?:(?:\\+?91[\\s-]?|0)?[6-9]\\d{4}[\\s-]?\\d{5}|(?:(?:\\+?91|0)${GAP})?[6-9](?:${GAP}\\d){9})(?!\\d)`, 'gu');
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

// Ordinary words that stand where a name would: "i am busy", "nobody here", "myself after 6". In small letters
// nothing else tells them from a name. A word missing here only keeps that message from the LLM.
const GREETING = 'hi+|hello|helo|hey|dear|namaste|namaskar|vanakkam|yes|yeah|yep|haan|ha|ok|okay|okey|sir|madam|maam|mam|bhai|bhaiya|ji|sorry|thanks|morning|afternoon|evening|night|good';
const NO_NAME = `${NOT_NAME}|${GREETING}|\\p{L}{2,}ing|` +
  'am|are|were|be|been|he|she|they|its|me|us|our|your|their|there|then|than|that|these|those|what|who|whom|when|where|why|how|which|if|because|as|or|so|too|very|really|just|only|also|even|still|again|' +
  'no|none|nobody|noone|one|someone|somebody|anyone|anybody|everyone|everybody|all|any|both|some|other|another|same|such|much|more|most|less|little|bit|quite|pretty|almost|about|like|' +
  'now|today|tomorrow|tmrw|tonight|yesterday|later|soon|early|late|always|never|already|currently|presently|usually|mostly|actually|probably|maybe|definitely|absolutely|completely|totally|extremely|seriously|honestly|sometimes|' +
  'sunday|monday|tuesday|wednesday|thursday|friday|saturday|weekend|weekends|weekdays|daily|after|before|by|till|until|since|once|instead|during|between|around|near|nearby|next|over|under|up|down|off|out|away|back|inside|outside|with|without|through|' +
  'home|house|flat|room|gate|door|shop|office|work|duty|hospital|school|college|hostel|hotel|town|city|village|station|abroad|somewhere|anywhere|nowhere|place|address|location|area|building|floor|side|left|right|' +
  'busy|free|available|unavailable|ready|sure|unsure|fine|well|better|great|cool|happy|unhappy|glad|sad|angry|upset|annoyed|irritated|frustrated|disappointed|worried|afraid|scared|confused|bored|tired|fed|sick|ill|unwell|pregnant|hungry|' +
  'able|unable|alone|stuck|gone|done|finished|interested|flexible|comfortable|aware|unaware|certain|serious|desperate|grateful|thankful|pleased|shocked|surprised|married|old|new|poor|broke|disabled|allergic|' +
  'customer|owner|tenant|resident|student|doctor|teacher|driver|patient|security|guard|watchman|neighbou?r|family|people|kids?|child|children|baby|wife|husband|mother|father|mom|mum|dad|parents|brother|sister|son|daughter|friend|uncle|aunty?|' +
  'come|came|comes|go|went|bring|leave|keep|kept|drop|put|give|get|take|stay|stays|wait|stop|reply|write|type|click|press|sign|live|lives|lived|works?|need|want|have|has|had|do|does|did|will|would|can|could|shall|should|must|may|might|let|use|' +
  'parcel|package|order|item|product|box|delivery|courier|boy|guy|man|person|agent|team|staff|service|message|number|phone|money|cash|card|upi|payment|rain|water|traffic|strike|lockdown|problem|issue|emergency|wedding|function|holiday|' +
  'ghar|bahar|gaon|idhar|yahan|wahan|abhi|toh|bhi|pe|par|koi|sab|log|nhi';
const N = `(?!(?:${NO_NAME})${END})${NAME_WORD}`;
const SOME_NAME = `${N}(?:\\s+${N}){0,2}`;
// The customer's own name alone, already masked, says nothing more.
const OWN_NAME_ONLY = `\\[NAME_1\\](?!\\s+${N})`;
// The beginning of a sentence, a greeting in front of it included.
const SENTENCE = `(?<=(?:^|[.!?,;:।\\n]|${START}(?:${GREETING}))\\s*)`;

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
  // "i am rakesh gupta"
  re(`(${START}(?:i am|i['’]?m|iam)\\s+)((?!${OWN_NAME_ONLY})${SOME_NAME})`),
  // "Rakesh here", "Rakesh this side"
  re(`(${SENTENCE})((?!${OWN_NAME_ONLY})${SOME_NAME})(?=\\s+(?:here|this side)${END})`),
  // "myself Rakesh", but not "I will collect it myself"
  re(`((?<!${START}(?:it|up|by|for|to|will|can|come|collect)\\s+)${START}myself\\s+)((?!${OWN_NAME_ONLY})${SOME_NAME})`),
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
