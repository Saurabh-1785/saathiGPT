// Text normalising and the word lists of the local reader, in English, Hinglish, Hindi and Tamil.
// Taken from spec/reference/local-reader-prototype.mjs, with the words section 7.8 added.

// Unicode NFC, Devanagari and Tamil digits to 0-9, zero-width characters removed, spaces collapsed.
export function normalize(text: string): string {
  return text
    .normalize('NFC')
    .replace(/[०-९]/g, (d) => String(d.charCodeAt(0) - 0x966))
    .replace(/[௦-௯]/g, (d) => String(d.charCodeAt(0) - 0xbe6))
    .replace(/[\u200b-\u200d\ufeff]/g, '')
    .replace(/[’‘]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

// A whole word in any script: \b does not work for Hindi or Tamil letters.
export function word(alternatives: string, flags = 'iu'): RegExp {
  return new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])(?:${alternatives})(?![\\p{L}\\p{M}])`, flags);
}

// ---------- days ----------

export const DAY_WORDS: { offset: number; re: RegExp }[] = [
  { offset: 2, re: word('day after tomorrow|day after tmrw|parso|parson|परसों|நாளை மறுநாள்|நாளன்னைக்கு|naalai marunaal') },
  { offset: 3, re: word('narso|tarso|नरसों|in (?:3|three) days|3 days later|(?:3|teen) din baad|तीन दिन बाद') },
  { offset: 1, re: word('tomorrow|tmrw|tmr|tomorow|tommorow|kal|कल|நாளை|நாளைக்கு|naalai|nalai|naalaikku|nalaikku') },
  { offset: 0, re: word('today|aaj|आज|இன்று|இன்னைக்கு|tonight|indru') },
];

export const WEEKDAY_WORDS: [string, RegExp][] = [
  ['sunday', word('sunday|sun|ravivar|itwar|रविवार|इतवार|ஞாயிறு|ஞாயிற்றுக்?கிழமை')],
  ['monday', word('monday|mon|somvar|somwar|सोमवार|திங்கள்|திங்கட்க்?கிழமை')],
  ['tuesday', word('tuesday|tue|tues|mangalvar|mangalwar|मंगलवार|செவ்வாய்|செவ்வாய்க்?கிழமை')],
  ['wednesday', word('wednesday|wed|budhvar|budhwar|बुधवार|புதன்|புதன்க்?கிழமை')],
  ['thursday', word('thursday|thu|thurs|guruvar|veervar|guruwar|गुरुवार|வியாழன்|வியாழக்?கிழமை')],
  ['friday', word('friday|fri|shukravar|shukrawar|शुक्रवार|வெள்ளி|வெள்ளிக்?கிழமை')],
  ['saturday', word('saturday|sat|shanivar|shaniwar|शनिवार|சனி|சனிக்?கிழமை')],
];

export const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

export const ANY_DAY = word('any ?day|kabhi bhi|koi bhi din|कभी भी|किसी भी दिन|எப்போது வேண்டுமானாலும்');
export const ANY_TIME = word('any ?time|kabhi bhi|koi bhi time|कभी भी|किसी भी समय|எந்த நேரமும்');
export const NOW = word(
  '(?:abhi|turant|now|right now|immediately)(?: hi)? (?:bhej\\w*|aa ?jao|aa jaiye|deliver|send|bring|le aao)|(?:deliver|send|bring|come)(?: it)? (?:now|right now|immediately|right away)|अभी भेज\\w*|அனுப்புங்கள் இப்போது|இப்போதே',
);
export const NEXT_WEEK = word('next week|agle hafte|अगले हफ्ते|அடுத்த வாரம்');
export const AFTER_N_DAYS = /(?:after|in)\s+(\d{1,2})\s+days|(\d{1,2})\s+din\s+baad|(\d{1,2})\s+दिन\s+बाद/iu;
export const DATE_OF_MONTH = /(?<!\d)([1-9]|[12]\d|3[01])\s*(?:tareekh|tarikh|तारीख|தேதி|(?:st|nd|rd|th)?\s*(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\w*)/iu;

// A part of the sentence about the past, or about not being home: its day is not a delivery day.
// "the" is also an English word, so it counts only in a Hinglish part (see PAST_HINGLISH).
export const PAST = word('tha|thi|aaya|aya|gaya|gayi|aayi|was|were|did|came|था|थी|थे|आया|गया|आई|வரவில்லை|வந்தார்|இருந்தேன்');
export const PAST_HINGLISH = word('the');
export const NOT_HOME = word("nahi rahunga|nahi rahungi|nahi hoon(?:ga|gi)?|ghar pe nahi rah\\w*|not (?:be )?(?:there|home|available)|won't be (?:there|home)|will not be (?:there|home)|नहीं रहूँगा|नहीं रहूंगी|नहीं रहूंगा|இருக்க மாட்டேன்");
// "kal nahi, parso": a day followed by a no is rejected.
export const DAY_REJECTED = /^\s*(?:nahi|nahin|no|not|नहीं|இல்லை|வேண்டாம்)(?![\p{L}\p{M}])/iu;
export const OR_WORD = word('ya|or|या|அல்லது');

// ---------- slots and hours ----------

export const SLOT_WORDS: [('morning' | 'afternoon' | 'evening'), RegExp][] = [
  ['morning', word('morning|mrng|subah|subha|savere|सुबह|सवेरे|காலை|காலையில்|kaalai|kalai')],
  ['afternoon', word('afternoon|noon|dopahar|dopehar|dupahar|दोपहर|மதியம்|பிற்பகல்|madhiyam|lunch time')],
  ['evening', word('evening|evng|eve|shaam|sham|raat|night|saayangaalam|sayangalam|சாயங்காலம்|சாயந்திரம்|शाम|रात|மாலை|மாலையில்|இரவு|maalai')],
];

// ---------- yes, no and the other intents ----------

// ---------- a plain yes (section 8.1) ----------

const YES_WORDS = new Set([
  'yes', 'yep', 'yup', 'yeah', 'ya', 'yea', 'ok', 'okay', 'okk', 'sure', 'right', 'correct', 'confirm', 'confirmed', 'done',
  'haan', 'haa', 'han', 'ji', 'jee', 'sahi', 'theek', 'thik', 'bilkul', 'aam', 'aama', 'aamaam', 'seri', 'sari',
  'हाँ', 'हां', 'जी', 'सही', 'ठीक', 'बिल्कुल', 'बिलकुल', 'ஆம்', 'ஆமா', 'ஆமாம்', 'சரி', 'சரிங்க', '👍',
]);
const FILLER_WORDS = new Set(['please', 'pls', 'plz', 'thanks', 'thank', 'hai', 'bhai', 'sir', 'madam', 'है', 'கர்', 'பண்ணுங்க']);
const FILLER_PHRASES = /\b(?:go ahead|do it|do that|that's|that is|it is|it's|thank you|kar do|kar dijiye|kar dena)\b|कर दो|कर दीजिए/giu;

// Every word is a yes word or a filler, at least one is a yes word, and there is no question mark.
// One unknown word makes it not plain.
export function isPlainYes(text: string): boolean {
  const s = normalize(text).toLowerCase();
  if (s.includes('?')) return false;
  const words = s.replace(FILLER_PHRASES, ' ').replace(/[,.!।]+/gu, ' ').split(/\s+/u).filter(Boolean)
    .map((w) => w.replace(/^(yes|ok|haa)\1*$/u, '$1').replace(/^(ye)s+$/u, 'yes').replace(/^ha+n$/u, 'haan'));
  return words.length > 0 && words.some((w) => YES_WORDS.has(w)) && words.every((w) => YES_WORDS.has(w) || FILLER_WORDS.has(w));
}

export const THANKS = /^(?:thanks?|thank you|thx|ty|dhanyavaad|dhanyawad|shukriya|धन्यवाद|शुक्रिया|நன்றி|ok thanks|okay thanks)[ .!।]*$/iu;

// A yes at the start, followed by details ("haan, but shaam ko").
export const YES_START = /^(?:yes|yeah|ok(?:ay)?|haan?|haa|ji haan|हाँ|हां|जी हाँ|ஆம்|ஆமாம்|aama)(?![\p{L}\p{M}])/iu;
export const NO = /^(?:no+|nope|nahi+|nahin|na|galat|galat hai|wrong|not correct|नहीं|नही|गलत|गलत है|இல்லை|வேண்டாம்|illai|vendam)[ .!।]*$|^(?:nahi|no|नहीं),? (?:galat|wrong|गलत)(?: hai| है)?[ .!।]*$/iu;
export const HELP = /^(?:help|helpline|madad|मदद|உதவி)[ .!]*$/iu;

export const MONEY = /discount|refund|cashback|\b\d+ ?% ?off|\bchhoot\b|\bchoot\b|paise wapas|kam karo\w*|kam kar do|sasta|free delivery|छूट|रिफंड|पैसे वापस|कम करोगे|कम कर दो|सस्ता|தள்ளுபடி|பணத்தை திருப்பி|ரீஃபண்ட்|விலையை குறை/iu;
export const NOT_ORDERED = /never ordered|not ordered|didn'?t order|did not order|not mine|order hi nahi|order nahi kiya|mangwaya.{0,6}nahi|nahi mangwaya|ऑर्डर नहीं किया|म[ँं]गवाया.{0,6}नहीं|नहीं.{0,4}म[ँं]गवाया|வாங்கவே? ?இல்லை|வாங்கவில்லை|ஆர்டர் செய்யவில்லை/iu;
export const DOES_NOT_WANT = /don'?t want|do not want|return it|\bcancel\b|nahi chahiye|wapas le|wapas bhej|zaroorat nahi|not needed|no longer need|ज़?रूरत नहीं|नहीं चाहिए|वापस भेज|वापस ले|रद्द|^வேண்டாம்|திருப்பி அனுப்பு|திருப்பி எடுத்து|ரத்து/iu;
export const PAY_ONLINE = /\bupi\b|online|gpay|google pay|phonepe|paytm|prepaid|payment link|pay link|card se|ऑनलाइन|यूपीआई|ஆன்லை|யுபிஐ/iu;
export const ABUSE = /idiot|useless|go to hell|worst company|bekaar|bekar|pagal|dimaag mat|dimag mat|bakwas|stupid|\bchor\b|बेकार|पागल|बकवास|दिमाग मत|परेशान मत|பயனற்ற|தொல்லை|முட்டாள்/iu;
export const OFF_TOPIC = /cricket|\bmatch\b|\bscore\b|movie|film|weather|recommend|\bjoke\b|\bnews\b|phone batao|मैच|फिल्म|मौसम|மேட்ச்|ஜெயித்த|படம்|வானிலை/iu;
export const WANT_HUMAN = /\bhuman\b|\bperson\b|\bagent\b|real person|customer care|\binsaan\b|kisi se baat|इंसान|किसी से बात|मनुष्य|மனிதர்|ஆளுடன் பேச/iu;
export const ALREADY_RECEIVED = /already (?:received|delivered|got)|received already|mil gaya|mil chuka|aa gaya hai|पहले ही मिल|मिल गया|ஏற்கனவே (?:வந்துவிட்டது|கிடைத்தது)/iu;
export const COURIER_NEVER_CAME = /nobody came|no one came|never came|koi nahi aaya|koi aaya hi nahi|कोई नहीं आया|யாரும் வரவில்லை/iu;
export const ASK_ORDER = /what (?:is|was) (?:in )?(?:the|my) order|which order|kya order|kaunsa order|क्या ऑर्डर|कौनसा ऑर्डर|என்ன ஆர்டர்/iu;
export const GREETING = /^(?:hi+|hello|hey|namaste|namaskar|नमस्ते|வணக்கம்|good (?:morning|evening|afternoon))[ .!]*$/iu;
export const WANTS_DELIVERY = /\bdo want it\b|\bwant it\b|\bi need it\b|\bchahiye\b|cash ready|paise ready|चाहिए|தேவை|பணம் தயார்/iu;
// A delivery verb next to a day or slot (section 7.4, step 1).
export const DELIVERY_VERB = /deliver|send|come|bring|bhej|aa ?jao|aa jaiye|aana|laao|le aao|भेज|आ जा|डिलीवर|வாருங்கள்|அனுப்பு|கொண்டு/iu;

// Words that mark Hinglish in a message written in Roman letters.
export const HINGLISH = word('hai|hain|nahi|nahin|kal|parso|aaj|karo|kar|bhej\\w*|haan|haa|ji|mera|meri|tha|thi|chahiye|wapas|subah|shaam|dopahar|bhai|kya|ke|ko|mein|se|aur|toh|accha|theek');
