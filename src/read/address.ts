// Address and pincode detector (section 7.3) and local address parser (section 7.4).
// The detector runs on every customer message before any LLM call. It would rather flag too much:
// a false alarm only means the local reader handles the message.
import { splitRequest } from './clauses.ts';
import { CITY_NAMES, normalize, word } from './words.ts';

// `unsure`: words in line1 or the landmark that may not belong there (section 7.4, step 1).
export type ParsedAddress = { line1?: string; landmark?: string; pincode?: string; badPincode?: string; unsure?: string[] };

const HOUSE = /\b(?:flat|plot|house|h\.? ?no|door|shop|room|block|tower|wing|floor|gali|lane|street|road|rd|nagar|colony|sector|society|apartments?|apts?|vihar|enclave|layout|cross|main road|marg|chowk|mohalla|puram|salai|theru|bagh|extension|phase|building|bldg|makaan|makan)\b|फ्लैट|मकान|गली|नगर|कॉलोनी|सेक्टर|सड़क|मोहल्ला|रोड|मार्ग|ப்ளாட்|வீடு|வீட்டு எண்|தெரு|நகர்|சாலை|கதவு எண்/iu;
// Nearness words, shared by the detector and the parser (section 7.4): the landmark comes after
// the first list ("near SBI ATM") and before the second ("SBI ATM ke paas").
const NEAR_AFTER = ['near', 'landmark', 'opposite', 'opp', 'behind', 'beside', 'next to'];
const NEAR_BEFORE = [
  'ke paas', 'ke pass', 'ke samne', 'ke saamne', 'ke peeche', 'ke bagal mein', 'ke bagal me', 'ke bagal',
  'के पास', 'के सामने', 'के पीछे', 'के बगल में', 'के बगल', 'அருகில்', 'பக்கத்தில்', 'எதிரில்',
];
const NEAR = new RegExp(`\\b(?:${NEAR_AFTER.join('|')})\\b|(?:${NEAR_BEFORE.join('|')})`, 'iu');
const LANDMARK_AFTER = new RegExp(`(?:^|[,\\s])(?:${NEAR_AFTER.join('|')})\\s*[.:]?\\s*([^,]+)`, 'i');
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
const CITY = new RegExp(
  `\\b(?:${CITY_NAMES.flatMap((c) => [c.en, ...(c.also ?? [])]).join('|')})\\b|` +
    CITY_NAMES.flatMap((c) => [c.hi, c.ta]).filter(Boolean).join('|'),
  'iu',
);
const PLACE = /\b(?:ward|park|bazaar|bazar|market|office|complex|residency|heights|villa|nilaya|bhavan|bhawan|hostel|pg|ganj|pur)\b/i;
// "Send it to X", unless X is me, home, my home, my house, the door, or a number.
const SEND_ELSEWHERE = /\b(?:deliver|send|ship|bhej\w*)\b.{0,25}\b(?:to|at)\s+(?!(?:me|home|my home|my house|us|the door|same|night|noon|\d))/i;

// Opening phrases removed before parsing (step 3).
const LEAD = /^(?:(?:my|our) (?:house|home|office|flat|shop) (?:is at|is|at)\b|मेरा घर(?: है)?(?= )|ghar ka (?:address|pata):?|is\b|it's|mera (?:ghar|address|pata)(?: hai)?:?|new address is|sorry,?|the address is wrong\.?|house no is missing\.?|address galat hai\.?|ghar ka number missing tha\.?|full address:?|it is|address is|address:|new address:?|naya address:?|mera address:?|पता गलत है[।.]?|सही पता:?|मेरा पता:?|முகவரி தவறு\.?|சரியான முகவரி:?|माफ़ कीजिए,?|மன்னிக்கவும்,?)\s*/iu;

// Any opening phrase that ends in an address word with "is", "hai" or a colon after it:
// "correct address is", "mera naya pata hai", "என் புது முகவரி:" (step 3).
const ADDRESS_LEAD = /^(?:[\p{L}\p{M}']+\s+){0,4}?(?:address|pata|पता|முகவரி)\s*(?:is\b|hai\b|है|:)\s*:?\s*/iu;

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

// Words for a village, post office, district, floor, building, lane, market or road that the parser does not
// use. They only keep a message from the LLM: "I am in the village, send it after 3 days" is no new address,
// so detectAddress() and isNewAddress() do not know them.
const PLACE_ROMAN = 'village|vill|gaon|gaanv|gaav|gao?nv|(?<!\\d\\s?)gra+m|gra+ma?m|post(?! ?(?:lunch|dinner|noon))|dak ?ghar|dist|distt|district|zil+a|jil+a|zile|jile|' +
  'tehsil|tahsil|tehseel|taluka?|thaluka|mandal|thana|panchayat|kasba|basti|tola|maava?ttam|mavattam|manzil|manjil|maadi|apartment|flat|building|imarat|kattidam|block|plot|' +
  'chowk|chauk|chawk|chauraha|choraha|chowraha|mohalla|muhalla|galli|lane|gali|sandhu|sadak|road|street|veedhi|veethi|market|mandi|sandhai|santhai|bhavan|bhawan|niwas|nivas';
const PLACE_HINDI = 'ग्राम|गाँव|गांव|गाव|पोस्ट|डाकघर|डाकखाना|डाकखाने|ज़िला|जिला|ज़िले|जिले|जनपद|तहसील|थाना|थाने|पंचायत|कस्बा|कस्बे|टोला|बस्ती|मंज़िल|मंजिल|मंज़िले|माले|फ्लोर|अपार्टमेंट|अपार्टमेन्ट|' +
  'बिल्डिंग|इमारत|भवन|निवास|टावर|सोसाइटी|सोसायटी|ब्लॉक|ब्लाक|प्लॉट|प्लाट|चौक|चौराहा|चौराहे|मुहल्ला|मुहल्ले|मोहल्ले|वार्ड|लेन(?!\\s?-?\\s?देन)|गलियों|सड़क|मार्केट|बाज़ार|बाजार|मंडी|विहार';
// Tamil words take endings ("கிராமத்தில்", "ரோட்டில்"), so only the beginning has to match.
const PLACE_TAMIL = 'கிராம|ஊராட்சி|பஞ்சாயத்து|தபால்|அஞ்சல்|மாவட்ட|தாலுகா|தாலுக்கா|வட்டம்|மாடி|தளத்தில்|அபார்ட்மெ|அடுக்குமாடி|குடியிருப்பு|கட்டிடம்|கட்டிடத்|கட்டடம்|கட்டடத்|பில்டிங்|பிளாக்|ப்ளாக்|பிளாட்|பிளாட்|சவுக்|சௌக்|சந்து|சந்தில்|சந்துல|லேன்|' +
  'மார்க்கெட்|மார்கெட்|சந்தை|பஜார்|கடைவீதி|வீதி|ரோடு|ரோட்';
const ONLY_BLOCKS_LLM = [word(`${PLACE_ROMAN}|${PLACE_HINDI}`.normalize('NFC')), new RegExp(`(?<![\\p{L}\\p{M}])(?:${PLACE_TAMIL.normalize('NFC')})`, 'u')];

// Whether a message may hold part of an address, so that no LLM may see it, now or as history.
export function mayHoldAddress(text: string): boolean {
  const s = normalize(text);
  return detectAddress(s) || ONLY_BLOCKS_LLM.some((r) => r.test(s));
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
  const rest = splitMessage(s).address.replace(HOUR_WORDS, ' ');
  return HOUSE.test(rest) && (UNIT.test(rest) || /\d/.test(rest));
}

// The request words of a message, and the address without them (step 1).
const isPlace = (clause: string) => [HOUSE, NEAR, UNIT, PLACE, PIN_WORD].some((r) => r.test(clause));
export const splitMessage = (text: string) => splitRequest(text, isPlace);

export const NONE_LANDMARK = /^(?:none|no|nothing|nahi hai|nahi|koi nahi|nahin|नहीं है|नहीं|कोई नहीं|இல்லை)[ .!।]*$/iu;

export function parseAddress(text: string): ParsedAddress {
  const split = splitMessage(text);
  let s = split.address;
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
    s = s.replace(LEAD, '').replace(ADDRESS_LEAD, '').replace(/^[\s,.]+/, '');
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
    .replace(/(?:\s+(?:par|pe|mein|पर|में))?\s+(?:hai|है)(?=\s*(?:,|$))/giu, '')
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
  if (landmark) out.landmark = NONE_LANDMARK.test(landmark) ? '' : landmark;

  // Step 6: the rest is line1 if it holds a house word, a unit number or a place word.
  if (s && (HOUSE.test(s) || UNIT.test(s) || PLACE.test(s))) out.line1 = s;
  if (split.unsure.length && (out.line1 || out.landmark)) out.unsure = split.unsure;
  return out;
}
