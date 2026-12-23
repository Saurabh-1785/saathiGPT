// Address and pincode detector (section 7.3) and local address parser (section 7.4).
// The detector runs on every customer message before any LLM call. It would rather flag too much:
// a false alarm only means the local reader handles the message.
import { normalize, word } from './words.ts';

export type ParsedAddress = { line1?: string; landmark?: string; pincode?: string; badPincode?: string };

const HOUSE = /\b(?:flat|plot|house|h\.? ?no|door|shop|room|block|tower|wing|floor|gali|lane|street|road|rd|nagar|colony|sector|society|apartments?|apts?|vihar|enclave|layout|cross|main road|marg|chowk|mohalla|puram|salai|theru|bagh|extension|phase|building|bldg|makaan|makan)\b|फ्लैट|मकान|गली|नगर|कॉलोनी|सेक्टर|सड़क|मोहल्ला|रोड|मार्ग|ப்ளாட்|வீடு|வீட்டு எண்|தெரு|நகர்|சாலை|கதவு எண்/iu;
// Nearness words, shared by the detector and the parser (section 7.4): the landmark comes after
// the first list ("near SBI ATM") and before the second ("SBI ATM ke paas").
const NEAR_AFTER = ['near', 'landmark', 'opposite', 'opp', 'behind', 'beside', 'next to'];
const NEAR_BEFORE = [
  'ke paas', 'ke pass', 'ke samne', 'ke saamne', 'ke peeche', 'ke bagal mein', 'ke bagal me', 'ke bagal',
  'के पास', 'के सामने', 'के पीछे', 'के बगल में', 'के बगल', 'அருகில்', 'பக்கத்தில்', 'எதிரில்',
];
const NEAR = new RegExp(`\\b(?:${NEAR_AFTER.join('|')})\\b|(?:${NEAR_BEFORE.join('|')})`, 'iu');
const LANDMARK_AFTER = new RegExp(`(?:^|[,\\s])(?:${NEAR_AFTER.join('|')})\\s*:?\\s*([^,.]+)`, 'i');
const LANDMARK_BEFORE = new RegExp(`(?:^|,)\\s*([^,]+?)\\s*(?:${NEAR_BEFORE.join('|')})`, 'iu');
const PIN_WORD = /pin ?code|\bpin\b|पिनकोड|पिन कोड|பின்கோடு|பின் கோடு/iu;
// Letter names in Hindi and Tamil, as in "सी-12" or "ஏ-5". Not के or என், which are also common words.
const LETTERS = [
  'ए', 'बी', 'सी', 'डी', 'ई', 'एफ', 'जी', 'एच', 'आई', 'जे', 'एल', 'एम', 'एन', 'ओ', 'पी', 'क्यू', 'आर', 'एस', 'टी', 'यू', 'वी',
  'डब्ल्यू', 'एक्स', 'वाई', 'ज़ेड', 'जेड',
  'ஏ', 'பி', 'சி', 'டி', 'இ', 'எஃப்', 'ஜி', 'எச்', 'ஐ', 'ஜே', 'கே', 'எல்', 'எம்', 'ஓ', 'க்யூ', 'ஆர்', 'எஸ்', 'யூ', 'வி', 'டபிள்யூ',
  'எக்ஸ்', 'ஒய்', 'இசட்', 'இஸட்',
].map((l) => l.normalize('NFC')).join('|');
const UNIT = new RegExp(
  `\\b[a-z]{1,2}-?\\d{1,4}\\b|\\b\\d{1,4}[/-]\\d{1,4}\\b|\\b\\d{1,4},\\s*[a-z]|#\\s?\\d+|` +
    `(?<![\\p{L}\\p{M}])(?:${LETTERS})\\s?-?\\s?\\d{1,4}(?!\\d)(?!\\s*(?:बजे|baje|மணி))`,
  'iu',
);
const CITY = /\b(?:mumbai|delhi|bengaluru|bangalore|jaipur|pune|coimbatore|lucknow|hyderabad|chennai|patna|kolkata|gurgaon|gurugram|noida)\b|मुंबई|दिल्ली|बेंगलुरु|जयपुर|पुणे|लखनऊ|हैदराबाद|चेन्नई|पटना|कोलकाता|गुड़गांव|नोएडा|மும்பை|டெல்லி|பெங்களூரு|சென்னை|கோயம்புத்தூர்|ஹைதராபாத்/iu;
const PLACE = /\b(?:ward|park|bazaar|bazar|market|office|complex|residency|heights|villa|nilaya|bhavan|bhawan|hostel|pg|ganj|pur)\b/i;
// "Send it to X", unless X is me, home, my home, my house, the door, or a number.
const SEND_ELSEWHERE = /\b(?:deliver|send|ship|bhej\w*)\b.{0,25}\b(?:to|at)\s+(?!(?:me|home|my home|my house|us|the door|same|night|noon|\d))/i;

// Opening phrases removed before parsing (step 3).
const LEAD = /^(?:ghar ka (?:address|pata):?|is\b|it's|mera (?:ghar|address|pata)(?: hai)?:?|new address is|sorry,?|the address is wrong\.?|house no is missing\.?|address galat hai\.?|ghar ka number missing tha\.?|full address:?|it is|address is|address:|new address:?|naya address:?|mera address:?|पता गलत है[।.]?|सही पता:?|मेरा पता:?|முகவரி தவறு\.?|சரியான முகவரி:?|माफ़ कीजिए,?|மன்னிக்கவும்,?)\s*/iu;

// Any opening phrase that ends in an address word with "is", "hai" or a colon after it:
// "correct address is", "mera naya pata hai", "என் புது முகவரி:" (step 3).
const ADDRESS_LEAD = /^(?:[\p{L}\p{M}']+\s+){0,4}?(?:address|pata|पता|முகவரி)\s*(?:is\b|hai\b|है|:)\s*:?\s*/iu;

// Day, weekday and slot words, with a verb next to them, go to the date rules (step 1).
const WHEN_WORDS = [
  'day after tomorrow', 'tomorrow', 'today', 'parso', 'kal', 'aaj', 'परसों', 'कल', 'आज', 'நாளை மறுநாள்', 'நாளை', 'இன்று',
  'morning', 'afternoon', 'evening', 'subah', 'dopahar', 'shaam', 'sham', 'सुबह', 'दोपहर', 'शाम', 'காலை', 'மதியம்', 'மாலை',
].join('|');
const WEEKDAYS = 'sunday|monday|tuesday|wednesday|thursday|friday|saturday|somvar|mangalvar|budhvar|guruvar|shukravar|shanivar|सोमवार|मंगलवार|बुधवार|गुरुवार|शुक्रवार|शनिवार|திங்கள்|செவ்வாய்|புதன்|வியாழன்|வெள்ளி|சனி';
const WITH_VERB = new RegExp(`(^|[\\s,.])(?:(?:please )?(?:come|deliver|send|bring)(?: it)?(?: on)?\\s+)?(?:${WEEKDAYS})(?=$|[\\s,.!।])`, 'giu');
const WHEN = new RegExp(`(^|[\\s,])(?:${WHEN_WORDS})(?:\\s+(?:ko|mein|me|को|में))?(?=$|[\\s,.!।])`, 'giu');
const SEND_VERB = /\b(?:bhej do|bhej dena|aa jao|bhejna)\b/giu;

const NUMBER = /(?<!\d)(\d[\d ]{3,8}\d)(?!\d)/g;

type Num = { raw: string; digits: string; index: number };

function numbers(text: string): Num[] {
  return [...text.matchAll(NUMBER)].map((m) => ({ raw: m[1]!, digits: m[1]!.replace(/ /g, ''), index: m.index! }));
}

function pincodeLike(text: string): Num[] {
  return numbers(text).filter((n) => n.digits.length >= 5 && n.digits.length <= 7);
}

export function detectAddress(text: string): boolean {
  const s = normalize(text);
  return [HOUSE, NEAR, PIN_WORD, UNIT, CITY, PLACE, SEND_ELSEWHERE].some((r) => r.test(s)) || pincodeLike(s).length > 0;
}

const ADDRESS_WORD = /\b(?:address|pata)\b|पता|முகவரி/iu;
const HOUR_WORDS = /\b(?:after|before|at|by|till|from)\s+\d{1,2}\b|\d{1,2}\s*(?:am|pm|baje|bje|o'?clock)\b|\d{1,2}\s*(?:बजे|மணி\S*)/giu;

// Section 7.3: an address found only blocks the LLM. It is a new address only with a pincode-like
// number, a pincode word, an address word, or a house or area word with a number. Day and time
// words are taken out first, so "after 4" does not count. (An ADDRESS_ISSUE chat, or an awaited
// address part, is decided by the caller.)
export function isNewAddress(text: string): boolean {
  const s = normalize(text);
  if (pincodeLike(s).length || PIN_WORD.test(s) || ADDRESS_WORD.test(s)) return true;
  const rest = stripWhen(s).replace(HOUR_WORDS, ' ');
  return HOUSE.test(rest) && (UNIT.test(rest) || /\d/.test(rest));
}

function stripWhen(s: string): string {
  return s.replace(WITH_VERB, '$1').replace(SEND_VERB, '').replace(WHEN, '$1').replace(/\s+/g, ' ').trim();
}

export function parseAddress(text: string): ParsedAddress {
  let s = stripWhen(normalize(text));
  const out: ParsedAddress = {};

  // Step 2: the last number of 5 to 7 digits.
  const last = pincodeLike(s).at(-1);
  if (last) {
    if (/^[1-9]\d{5}$/.test(last.digits)) out.pincode = last.digits;
    else out.badPincode = last.digits;
    s = s.slice(0, last.index) + s.slice(last.index + last.raw.length);
  }

  // Step 3: the pincode word and opening phrases.
  s = s
    .replace(/(?:,|\s|-)*\b(?:pin ?code|pin)\b\s*(?:is|hai|:|-)?|(?:,|\s)*(?:पिनकोड|पिन कोड|பின்கோடு|பின் கோடு)\s*:?/giu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  for (let before = ''; before !== s; ) {
    before = s;
    s = s.replace(LEAD, '').replace(ADDRESS_LEAD, '');
  }

  // Step 4: the landmark.
  let landmark: string | undefined;
  const after = s.match(LANDMARK_AFTER);
  const before = after ? null : s.match(LANDMARK_BEFORE);
  const found = after ?? before;
  if (found) {
    landmark = found[1]!.trim();
    s = s.replace(found[0], '');
  }

  s = s
    .replace(word('hai|है'), '')
    .replace(/(\s*[,.]\s*){2,}/g, ', ')
    .replace(/[\s,.।]+$/u, '')
    .replace(/^[\s,.]+/, '')
    .trim();

  // Step 5: a "landmark" with a digit and a house word belongs to line1.
  if (landmark && /\d/.test(landmark) && HOUSE.test(landmark)) {
    s = [landmark, s].filter(Boolean).join(', ');
    landmark = undefined;
  }
  if (landmark) out.landmark = landmark;

  // Step 6: the rest is line1 if it holds a house word, a unit number or a place word.
  if (s && (HOUSE.test(s) || UNIT.test(s) || PLACE.test(s))) out.line1 = s;
  return out;
}
