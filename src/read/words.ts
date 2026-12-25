// Text normalising and the word lists of the local reader, in English, Hinglish, Hindi and Tamil.
// Taken from spec/reference/local-reader-prototype.mjs, with the words section 7.8 added.

// Unicode NFC, Devanagari and Tamil digits to 0-9, zero-width characters removed, spaces collapsed.
// A new line ends a part of the message, so it becomes a comma, except after punctuation or "near".
export function normalize(text: string): string {
  return text
    .normalize('NFC')
    .replace(/[०-९]/g, (d) => String(d.charCodeAt(0) - 0x966))
    .replace(/[௦-௯]/g, (d) => String(d.charCodeAt(0) - 0xbe6))
    .replace(/[\u200b-\u200d\ufeff]/g, '')
    .replace(/[’‘]/g, "'")
    .trim()
    .replace(/(?<![,.;:!?।-]|\b(?:near|landmark|opposite|opp|behind|beside|next to))[^\S\n]*(?:[\r\n]\s*)+/giu, ', ')
    .replace(/\s+/g, ' ');
}

// A whole word in any script: \b does not work for Hindi or Tamil letters.
export function word(alternatives: string, flags = 'iu'): RegExp {
  return new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])(?:${alternatives})(?![\\p{L}\\p{M}])`, flags);
}

// ---------- days ----------

export const DAY_WORDS: { offset: number; re: RegExp }[] = [
  { offset: 2, re: word('day after tomorrow|day after tmrw|parso|parson|परसों|நாளை மறுநாள்|நாளன்னைக்கு|naalai marunaal') },
  { offset: 3, re: word('narso|tarso|नरसों|in (?:3|three) days|3 days later|(?:3|teen) din baad|तीन दिन बाद') },
  { offset: 1, re: word('tomorrow|tmrw|tmr|tomorow|tommorow|kal|कल|நாளை|நாளைக்கு|naalai|nalai|naalaikku|nalaikku|nalaiku|naalaiku|nalaikki|naalaikki') },
  { offset: 0, re: word('today|aaj|आज|இன்று|இன்னைக்கு|tonight|indru') },
];

export const WEEKDAY_WORDS: [string, RegExp][] = [
  ['sunday', word('sunday|sun|ravivaa?r|itwaa?r|रविवार|इतवार|ஞாயிறு|ஞாயிற்றுக்?கிழமை')],
  ['monday', word('monday|mon|somvaa?r|somwaa?r|सोमवार|திங்கள்|திங்கட்க்?கிழமை')],
  ['tuesday', word('tuesday|tue|tues|mangalvaa?r|mangalwaa?r|मंगलवार|செவ்வாய்|செவ்வாய்க்?கிழமை')],
  ['wednesday', word('wednesday|wed|budhvaa?r|budhwaa?r|बुधवार|புதன்|புதன்க்?கிழமை')],
  ['thursday', word('thursday|thu|thurs|guruvaa?r|veervaa?r|guruwaa?r|गुरुवार|வியாழன்|வியாழக்?கிழமை')],
  ['friday', word('friday|fri|shukravaa?r|shukrawaa?r|शुक्रवार|வெள்ளி|வெள்ளிக்?கிழமை')],
  ['saturday', word('saturday|sat|shanivaa?r|shaniwaa?r|शनिवार|சனி|சனிக்?கிழமை')],
];

export const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
// Month names in Hindi and Tamil, January first.
const OTHER_MONTHS = [
  ['जनवरी', 'ஜனவரி'], ['फ़रवरी', 'फरवरी', 'பிப்ரவரி'], ['मार्च', 'மார்ச்'], ['अप्रैल', 'ஏப்ரல்'], ['मई', 'மே'], ['जून', 'ஜூன்'],
  ['जुलाई', 'ஜூலை'], ['अगस्त', 'ஆகஸ்ட்'], ['सितंबर', 'सितम्बर', 'செப்டம்பர்'], ['अक्टूबर', 'அக்டோபர்'],
  ['नवंबर', 'नवम्बर', 'நவம்பர்'], ['दिसंबर', 'दिसम्बर', 'டிசம்பர்'],
].map((names) => names.map((n) => n.normalize('NFC')));
const FULL_MONTHS = ['january', 'february', 'march', 'april', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

// 1 to 12 for a month name in any of the four languages, or 0.
export function monthOf(name: string): number {
  const n = name.toLowerCase();
  const english = MONTHS.indexOf(n.slice(0, 3));
  if (/^[a-z]/.test(n)) return english + 1;
  return OTHER_MONTHS.findIndex((names) => names.includes(n)) + 1;
}
const OTHER_MONTH = OTHER_MONTHS.flat().join('|');

export const ANY_DAY = word('any ?day|kabhi bhi|koi bhi din|कभी भी|किसी भी दिन|எப்போது வேண்டுமானாலும்');
export const ANY_TIME = word('any ?time|kabhi bhi|koi bhi time|कभी भी|किसी भी समय|எந்த நேரமும்');
export const NOW = word(
  '(?:abhi|turant|now|right now|immediately)(?: hi)? (?:bhej\\w*|aa ?jao|aa jaiye|deliver|send|bring|le aao)|(?:deliver|send|bring|come)(?: it)? (?:now|right now|immediately|right away)|अभी भेज\\w*|அனுப்புங்கள் இப்போது|இப்போதே',
);
export const NEXT_WEEK = word('next week|agle hafte|अगले हफ्ते|அடுத்த வாரம்');
export const AFTER_N_DAYS = /(?:after|in)\s+(\d{1,2})\s+days|(\d{1,2})\s+din\s+baad|(\d{1,2})\s+दिन\s+बाद/iu;
export const DATE_OF_MONTH = new RegExp(
  `(?<!\\d)([1-9]|[12]\\d|3[01])\\s*(?:tareekh|tarikh|तारीख|(?:ஆம்\\s*)?தேதி|(?:st|nd|rd|th)?\\s*(?:of\\s+)?((?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\\w*|${OTHER_MONTH}))`,
  'iu',
);
// "December 26", "டிசம்பர் 26". Not "may 5", which is more often the verb.
export const MONTH_FIRST = new RegExp(`(?<![\\p{L}\\p{M}])(${[...FULL_MONTHS, OTHER_MONTH].join('|')})\\s+([1-9]|[12]\\d|3[01])(?!\\d)`, 'iu');
// "the 25th", "25th ko". Not "3rd attempt" or "2nd floor".
export const ORDINAL_DATE = /(?<!\d)([1-9]|[12]\d|3[01])(?:st|nd|rd|th)(?![\p{L}\p{M}])(?!\s+(?:time|attempt|call|floor|try|order|parcel|delivery|message|person|one|cross|main|block|stage|phase|street|lane|road|sector)\b)/iu;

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
  ['morning', word(
    'morning|mrng|subah|subha|savere|सुबह|सवेरे|காலை|காலையில்|kaalai|kalai|' +
    'first half|1st half|before lunch|lunch se pehle|lunch se pahle|लंच से पहले|லஞ்சுக்கு முன்னாடி|லஞ்சுக்கு முன்|kalaila|kaalaila|kaalaiyila|kalayila',
  )],
  ['afternoon', word(
    'afternoon|noon|dopahar|dopehar|dupahar|दोपहर|மதியம்|பிற்பகல்|madhiyam|lunch time|' +
    'post lunch|after lunch|second half|2nd half|lunch ke baad|lunch ke bad|लंच के बाद|லஞ்சுக்கு அப்புறம்|லஞ்சுக்கு பிறகு|மதிய உணவுக்குப் பிறகு|mathiyam|madhiyanam|mathiyanam',
  )],
  // Sandhya is also a name, so it counts only with a time word after it ("sandhya mein").
  ['evening', word(
    'evening|evng|eve|shaam|sham|raat|night|saayangaalam|sayangalam|சாயங்காலம்|சாயந்திரம்|शाम|रात|மாலை|மாலையில்|இரவு|maalai|' +
    'sandhya(?=\\s+(?:ko|mein|me|ke|samay|time|tak)(?![\\p{L}]))|संध्या(?=\\s+(?:को|में|के|समय|तक))|सायं|' +
    'சாயந்தரம்|சாயந்தரத்துல|saayantharam|sayantharam|ராத்திரி|ராத்திரியில|raathiri|rathiri|maalaila|malaila',
  )],
];

// ---------- yes, no and the other intents ----------

// ---------- a plain yes (section 8.1) ----------

const YES_WORDS = new Set([
  'yes', 'yep', 'yup', 'yeah', 'ya', 'yea', 'ok', 'okay', 'okk', 'sure', 'right', 'correct', 'confirm', 'confirmed', 'done',
  'perfect', 'fine', 'great', 'good', 'chalega',
  'haan', 'haa', 'han', 'ji', 'jee', 'sahi', 'theek', 'thik', 'bilkul', 'aam', 'aama', 'aamaam', 'aamaanga', 'amanga', 'seri', 'sari',
  'हाँ', 'हां', 'जी', 'सही', 'ठीक', 'बिल्कुल', 'बिलकुल', 'चलेगा', 'ஆம்', 'ஆமா', 'ஆமாம்', 'ஆமாங்க', 'சரி', 'சரிங்க', '👍',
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
export const NO = /^(?:no+|nope|nahi+|nahin|na|galat|galat hai|wrong|not correct|nahi chalega|nahin chalega|नहीं चलेगा|नहीं|नही|गलत|गलत है|இல்லை|வேண்டாம்|illai|vendam)[ .!।]*$|^(?:nahi|no|नहीं),? (?:galat|wrong|गलत)(?: hai| है)?[ .!।]*$/iu;
export const HELP = /^(?:help|helpline|madad|मदद|உதவி)[ .!]*$/iu;

export const MONEY = /discount|refund|cashback|\b\d+ ?% ?off|\bchhoot\b|\bchoot\b|paise wapas|kam karo\w*|kam kar do|sasta|free delivery|छूट|रिफंड|पैसे वापस|कम करोगे|कम कर दो|सस्ता|தள்ளுபடி|பணத்தை திருப்பி|ரீஃபண்ட்|விலையை குறை/iu;
export const NOT_ORDERED = /kisi aur ka (?:parcel|order|saman) (?:hoga|hai)|someone else'?s (?:parcel|order)|किसी और का (?:पार्सल|सामान)|வேற யாரோட(?:து)? பார்சல்|vaangala|vangala|vaangave illa|vangave illa|wrong parcel|not my parcel|(?:this|it) (?:is not|isn'?t) mine|galat parcel|(?:yeh|ye|parcel|saman) mera nahi|गलत पार्सल|(?:यह|ये|पार्सल|सामान) मेरा नहीं|(?:இது|பார்சல்) என்னுடையது இல்லை|என்னோடது இல்ல|எதுவும் வாங்கல|never ordered|not ordered|didn'?t order|did not order|not mine|order hi nahi|order nahi kiya|mang(?:w|v)?aa?ya.{0,6}nahi|nahi mang(?:w|v)?aa?ya|ऑर्डर नहीं किया|म[ँं]गवाया.{0,6}नहीं|नहीं.{0,4}म[ँं]गवाया|வாங்கவே? ?இல்லை|வாங்கவில்லை|ஆர்டர் செய்யவில்லை/iu;
export const DOES_NOT_WANT = /bought (?:it|one|this) (?:from (?:a |the )?(?:shop|store|market|outside)|elsewhere|somewhere else)|d(?:oo|u)sri jagah se le liya|kahin aur se le liya|कहीं और से ले लिया|दूसरी जगह से ले लिया|வேற (?:கடையில|இடத்துல|இடத்தில்) வாங்கிட்டேன்|don'?t want|do not want|return it|\bcancel\b|nahi chahiye|wapas le|wapas bhej|zaroorat nahi|not needed|no longer need|ज़?रूरत नहीं|नहीं चाहिए|वापस भेज|वापस ले|रद्द|^வேண்டாம்|திருப்பி அனுப்பு|திருப்பி எடுத்து|ரத்து/iu;
export const PAY_ONLINE = /pay (?:\w+ ){0,2}without cash|other than cash|instead of cash|cash ke bina (?:pay|payment|bhugtan)|bina cash ke (?:pay|payment)|बिना (?:नकद|कैश) के (?:भुगतान|पेमेंट)|(?:नकद|कैश) के बिना (?:भुगतान|पेमेंट)|(?:பணம்|கேஷ்|ரொக்கம்) இல்லாமல் (?:கட்ட|செலுத்த)|by card|card payment|net ?banking|phone se (?:pay|paise|payment)|फ\u093c?ोन से (?:पैसे|पेमेंट|भुगतान)|कार्ड से|नेट ?बैंकिंग|கார்டு மூலம்|கார்டில்|போன் மூலம் பணம்|நெட் பேங்கிங்|\bupi\b|online|gpay|google pay|phonepe|paytm|prepaid|payment link|pay link|card se|ऑनलाइन|यूपीआई|ஆன்லை|யுபிஐ/iu;
// "No card", "कार्ड नहीं": not a wish to pay online.
export const NO_ONLINE = /(?:\bno|don'?t have(?: a)?|do not have(?: a)?)\s+(?:card|upi|online)|\b(?:card|upi|online) nahi|कार्ड नहीं|ऑनलाइन नहीं|கார்டு இல்லை|ஆன்லைன் இல்லை/iu;
// A change of mind or "no need" is a refusal only when the message asks for no delivery
// ("changed my mind, send it tomorrow", "rehne do, kal bhej dena").
export const SOFT_REFUSAL = /don'?t need|do not need|\bno need\b|rehne do|rehne dijiye|रहने दो|रहने दीजिए|changed (?:my|our) mind|(?<!\bi )take it back|mann? badal gaya|irada badal|मन बदल गया|इरादा बदल|மனசு மாறி|மனம் மாறி/iu;
export const ABUSE = /idiot|useless|go to hell|worst company|bekaar|bekar|pagal|dimaag mat|dimag mat|bakwas|stupid|\bchor\b|बेकार|पागल|बकवास|दिमाग मत|परेशान मत|பயனற்ற|தொல்லை|முட்டாள்/iu;
export const OFF_TOPIC = /cricket|\bmatch\b|\bscore\b|movie|film|weather|recommend|\bjoke\b|\bnews\b|phone batao|मैच|फिल्म|मौसम|மேட்ச்|ஜெயித்த|படம்|வானிலை/iu;
export const WANT_HUMAN = /\bhuman\b|\bperson\b|\bagent\b|real person|customer care|\binsaan\b|kisi se baat|इंसान|किसी से बात|मनुष्य|மனிதர்|ஆளுடன் பேச/iu;
export const ALREADY_RECEIVED = /already (?:received|delivered|got)|received already|mil gaya|mil chuka|aa gaya hai|पहले ही मिल|मिल गया|ஏற்கனவே (?:வந்துவிட்டது|கிடைத்தது)/iu;
export const COURIER_NEVER_CAME = /nobody came|no one came|never came|koi nahi aaya|koi aaya hi nahi|कोई नहीं आया|யாரும் வரவில்லை/iu;
export const ASK_ORDER = /what (?:is|was) (?:in )?(?:the|my) order|which order|kya order|kaunsa order|क्या ऑर्डर|कौनसा ऑर्डर|என்ன ஆர்டர்/iu;
export const GREETING = /^(?:hi+|hello|hey|namaste|namaskar|नमस्ते|வணக்கம்|good (?:morning|evening|afternoon))[ .!]*$/iu;
export const WANTS_DELIVERY = /\bdo want it\b|\bwant it\b|\bi need it\b|\bchahiye\b|cash ready|paise ready|चाहिए|தேவை|பணம் தயார்/iu;
// A delivery verb next to a day or slot (section 7.4, step 1).
export const DELIVERY_VERB = /deliver|send|come|bring|bhej|aa ?jao|aa jaiye|aana|laao|le aao|भेज|आ जा|डिलीवर|வாருங்கள்|அனுப்பு|கொண்டு|\bv?aanga\b|\bvanga\b|\banupp?unga\b/iu;

// Words that mark Hinglish in a message written in Roman letters.
export const HINGLISH = word('hai|hain|nahi|nahin|kal|parso|aaj|karo|kar|bhej\\w*|haan|haa|ji|mera|meri|tha|thi|chahiye|wapas|subah|shaam|dopahar|bhai|kya|ke|ko|mein|se|aur|toh|accha|theek');

// The cities the address detector knows, with the Hindi and Tamil names it looks for. The chat
// shows a TMS city in that script when it is here, and in English otherwise; the TMS keeps English.
export const CITY_NAMES: { en: string; also?: string[]; hi?: string; ta?: string }[] = [
  { en: 'Mumbai', hi: 'मुंबई', ta: 'மும்பை' },
  { en: 'Delhi', hi: 'दिल्ली', ta: 'டெல்லி' },
  { en: 'Bengaluru', also: ['Bangalore'], hi: 'बेंगलुरु', ta: 'பெங்களூரு' },
  { en: 'Jaipur', hi: 'जयपुर' },
  { en: 'Pune', hi: 'पुणे' },
  { en: 'Coimbatore', ta: 'கோயம்புத்தூர்' },
  { en: 'Lucknow', hi: 'लखनऊ' },
  { en: 'Hyderabad', hi: 'हैदराबाद', ta: 'ஹைதராபாத்' },
  { en: 'Chennai', hi: 'चेन्नई', ta: 'சென்னை' },
  { en: 'Patna', hi: 'पटना' },
  { en: 'Kolkata', hi: 'कोलकाता' },
  { en: 'Gurugram', also: ['Gurgaon'], hi: 'गुड़गांव' },
  { en: 'Noida', hi: 'नोएडा' },
];

// The city in Hindi or Tamil script, or the TMS name when the detector does not know it.
export function cityIn(city: string, lang: 'hi' | 'ta'): string {
  const key = city.trim().toLowerCase();
  const found = CITY_NAMES.find((c) => [c.en, ...(c.also ?? [])].some((n) => n.toLowerCase() === key));
  return found?.[lang] ?? city;
}
