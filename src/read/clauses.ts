// Parts an address message in two (section 7.4, step 1): the address, and what the customer asks for.
// The message is split into clauses at commas, full stops, new lines and the pincode. In each clause every
// word gets a kind, and a run of request words is taken out of the address and given to the day and time
// rules. A word that can be a request or a name ("evening Rose Villa") stays where it is; addressDoubts()
// finds it again just before the address is proposed, and the customer is asked for that part once more.
import { normalize, word } from './words.ts';

const nfc = (parts: string[]) => word(parts.join('|').normalize('NFC'), 'giu');

const WEEKDAY = 'sunday|monday|tuesday|wednesday|thursday|friday|saturday|ravivaa?r|itwaa?r|som[vw]aa?r|mangal[vw]aa?r|budh[vw]aa?r|guru[vw]aa?r|veervaa?r|shukra[vw]aa?r|shani[vw]aa?r|' +
  'रविवार|इतवार|सोमवार|मंगलवार|बुधवार|गुरुवार|शुक्रवार|शनिवार|ஞாயிறு|ஞாயிற்றுக்?கிழமை|திங்கள்|திங்கட்க்?கிழமை|செவ்வாய்|செவ்வாய்க்?கிழமை|புதன்|புதன்க்?கிழமை|வியாழன்|வியாழக்?கிழமை|வெள்ளி|வெள்ளிக்?கிழமை|சனி|சனிக்?கிழமை';
const SLOT = 'morning|afternoon|evening|evng|mrng|noon|night|tonight|subah|subha|savere|dopahar|dopehar|dupahar|shaam|sham|raat|' +
  'सुबह|सवेरे|दोपहर|शाम|रात|காலையில்|காலை|மதியம்|பிற்பகல்|மாலையில்|மாலை|சாயங்காலம்|சாயந்திரம்|சாயந்தரம்|இரவு|kaalai|kalai|madhiyam|mathiyam|maalai|saayangaalam|sayangalam';
const SURE_DAY = 'day after (?:tomorrow|tmrw)|today|tomorrow|tmrw|tomorow|tommorow|aaj|parso|parson|narso|आज|कल|परसों|नरसों|' +
  'நாளை மறுநாள்|நாளைக்கு|நாளை|நாளன்னைக்கு|இன்று|இன்னைக்கு|indru|innaikku|naalaikku|nalaikku|naalai|nalai';
const HOUR = "\\d{1,2}(?::\\d\\d)?\\s*(?:am|pm|o'?clock|baje|bje|बजे|மணிக்கு|மணி)";
const MONTH = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|जनवरी|फरवरी|मार्च|दिसंबर|ஜனவரி|டிசம்பர்)';
const DO = '(?: (?:do|dena|lena|dijiye|dijiyega|dijie|lijiye|lijiyega|ke|dein|de|दो|देना|लेना|दीजिए|दीजिये|दीजिएगा|लीजिए|दें|लें|के))*';
const KAR = '(?:kar|karo|karna|karke|karen|karein|kijiye|kijiyega|कर|करो|करना|करके|करें|कीजिए|कीजिये|कीजिएगा)';
// The rest of an instruction, up to a house number.
const NEARBY = '(?!\\s+(?:near|opposite|opp|behind|beside|next to)(?![\\p{L}]))';
const TAIL = '(?:(?!\\s+(?:flat|house|door|plot|shop|room|no)\\.?\\s*\\d)[^,.])*';

// Never part of an address.
const SURE = nfc([
  // asking for the delivery
  '(?:deliver|send|bring|ship)(?: (?:it|this|my|the|parcel|order|package|again|to me|to us|me|fast|soon|only))*(?: (?:to|at))?',
  'come (?:on|by|at|to|after|before|back|here|home|fast|soon|quickly|again)',
  `(?:bhej|bhejo|bhejna|bhejiye|bhejiyega|bhijwa|bhijwao|bhijwana)${DO}`, `(?:deliver|delivery|डिलीवर|डिलीवरी|डिलिवर|डिलिवरी) ${KAR}${DO}`,
  '(?:aa|le aa|la) ?(?:jao|jaiye|jaiyega|jana|jaana)', '(?:le )?(?:aana|aao|aaiye|aaiyega)', 'laao|lao|laiye|lekar aana', `pahunc?ha${DO}`,
  `भेज(?:ो|ना|िए|िये|िएगा|ें|कर|वा|वाओ|वाना)?${DO}`, `भिजवा(?:ओ|ना|इए)?${DO}`, '(?:ले )?(?:आओ|आना|आइए|आइये|आइएगा)', '(?:ले )?आ (?:जाओ|जाइए|जाइये|जाना)', 'लाओ|लाना|लाइए', `पहु[ँं]चा(?:ओ|ना)?${DO}`,
  '(?:கொண்டு|எடுத்து) ?(?:வாருங்கள்|வாங்க|வரவும்|வந்து(?: கொடுங்கள்| தாருங்கள்)?)', 'வாருங்கள்|வாங்க|வாங்கள்|வரவும்|வரலாம்', 'அனுப்புங்கள்|அனுப்புங்க|அனுப்பு|அனுப்பவும்|அனுப்பி (?:விடுங்கள்|வையுங்கள்)',
  'டெலிவரி (?:செய்யுங்கள்|செய்யவும்|பண்ணுங்கள்|பண்ணுங்க)', 'anupp?unga|anupp?ungal|vaanga|vanga|vaarunga|varunga|kondu (?:vaanga|vanga|vaarunga|varunga)',
  // days and times
  SURE_DAY, `(?:on|by|in the|this|next|before|after|till|until|around) (?:${WEEKDAY}|${SLOT})`, `kal (?:ko|tak|hi)|(?:${WEEKDAY}|${SLOT}) (?:ko|tak|mein|me|को|तक|में)`, 'next week|agle hafte|अगले हफ्ते|அடுத்த வாரம்',
  `(?:(?:after|before|by|till|until|around|at|from|between) )?(?:\\d{1,2}\\s*(?:am|pm)?\\s*(?:to|and|se|-|–)\\s*)?${HOUR}(?: (?:ke baad|ke bad|se pehle|se pahle|tak|onwards|के बाद|से पहले|तक|பிறகு|வரை|தக்குள்))?`,
  '(?:after|before|by|at) \\d{1,2}(?=\\s*(?:$|[,.]))', '\\d{1,2} ?(?:tareekh|tarikh|तारीख|தேதி)', '(?:on )?the \\d{1,2}(?:st|nd|rd|th)(?=\\s*(?:$|[,.]))', '\\d{1,2}(?:st|nd|rd|th) ko',
  'any ?time|any ?day|kabhi bhi|koi bhi (?:din|time)|कभी भी|किसी भी (?:दिन|समय)|எப்போது வேண்டுமானாலும்|எந்த நேரமும்',
  'asap|urgently|jaldi(?: se)?|quickly|soon|turant|abhi|right now|now|immediately|जल्दी(?: से)?|तुरंत|अभी|சீக்கிரம்|சீக்கிரமா|விரைவில்|விரைவாக|உடனே|இப்போது|இப்போதே|seekiram',
  // thanks, greetings and polite words
  'please|pls|plz|kindly|kripya|कृपया|प्लीज़|प्लीज|தயவு ?செய்து', '(?:many )?thanks(?: a lot)?|thank ?(?:you|u)(?: (?:so|very) much)?|thx|dhanyavaa?d|dhanyawaa?d|shukriya|धन्यवाद|शुक्रिया|நன்றி|nandri', 'hi+|hey|नमस्कार|வணக்கம்|vanakkam',
  // the customer's phone number, and "please update my address to"
  "(?:(?:my|mera|meri|mere|मेरा|என்|is|new|alternate|other) )*(?:(?:phone|mobile|contact|whatsapp|number|no\\.?|नंबर|फोन|मोबाइल|எண்|நம்பர்)(?: is| hai| है)?:? )*(?:\\+?91[\\s-]?|0)?[6-9]\\d{4}[\\s-]?\\d{5}(?!\\d)(?: hai| है)?",
  '(?:update|change|correct|use|note|take)(?: (?:my|the|this|new|delivery))* address(?: (?:to|as|is))?',
  // instructions for the courier
  `(?:call|phone|ring|contact|whatsapp|message|text|inform) (?:me|us|him|her|before|when|once|after|on|this|my|and|first|if|upon)(?:${NEARBY}[^,.])*?(?=$|[,.]|\\s+(?:near|opposite|opp|behind|beside|next to)(?![\\p{L}])|\\s+(?:flat|house|door|plot|shop|room|no)\\.?\\s*\\d)`,
  `(?:leave|keep|give|hand|drop|put) (?:it|this|over|with|the parcel|the order|the package|parcel|my parcel|at the|to the|in the|outside)${TAIL}`,
  `ring (?:the )?(?:door ?)?bell${TAIL}`, `(?:do not|don't|dont) (?:call|ring|leave|give|come|knock)${TAIL}`, 'before (?:coming|you come|delivery|delivering)|when you (?:come|reach|arrive)',
  `(?:call|phone|fone|ring|msg|message|contact|कॉल|फ़ोन|फोन|मैसेज|संपर्क) ${KAR}${DO}`, 'aa?ne (?:se (?:pehle|pahle)|ke (?:pehle|pahle))|आने (?:से|के) (?:पहले|पूर्व)|pahunch ?(?:kar|ke)|पहु[ँं]च ?कर',
  '\\S+ (?:ko|par|pe|ke paas|को|पर|के पास) (?:de|chh?od|rakh|दे|छोड़|रख) ?(?:do|dena|dijiye|jana|दो|देना|दीजिए|दें|जाना)', '(?:de|chh?od|rakh|दे|छोड़|रख) ?(?:do|dena|dijiye|jana|दो|देना|दीजिए|दें)', 'ghanti baja\\w*|घंटी बजा\\S*',
  '(?:வருவதற்கு|வரும்|வர்றதுக்கு) ?(?:முன்பு|முன்னாடி|முன்னால்|முன்)', '(?:கால்|போன்|ஃபோன்|call|phone) (?:பண்ணுங்கள்|பண்ணுங்க|பண்ணவும்|செய்யுங்கள்|செய்யவும்|pannunga|pannungal)', 'கூப்பிடுங்கள்|கூப்பிடுங்க|அழைக்கவும்|அழையுங்கள்', '\\S+(?:யிடம்|ிடம்|கிட்ட) (?:கொடுங்கள்|கொடுங்க|கொடுக்கவும்)|கொடுங்கள்|கொடுங்க|கொடுக்கவும்',
]);

// A request by itself, but also the beginning of names: Evening Star, Sunday Market, Kal Bhairav.
const MAYBE = nfc([WEEKDAY, 'good (?:morning|afternoon|evening|night)', SLOT, 'kal', 'come|call|fast|quick|urgent|hello|namaste|namaskar|नमस्ते', `\\d{1,2}(?:st|nd|rd|th)? (?:of )?${MONTH}|${MONTH} \\d{1,2}`]);
// Too common in names to doubt ("Sun City"), and a day only beside other request words.
const WEAK = nfc(['sun|mon|tue|tues|wed|thu|thurs|fri|sat|eve']);

const PLACE_NOUN = 'market|bazaa?r|haat|mandi|peth|wada|nagar|road|street|colony|apartments?|complex|residency|towers?|cent(?:re|er)|church|club|chowk|garden|park|school|बाज़ार|बाजार|मार्केट|पेठ|वाड़ा|मंडी|हाट|नगर|रोड|मार्ग|சந்தை|நகர்|சாலை|தெரு';
// Names that begin with such a word.
const NAME = nfc([
  `(?:${WEEKDAY}|${SLOT}|call|fast|quick|hello|namaste|नमस्ते|\\d{1,2}(?:th|st)? ${MONTH}) (?:${PLACE_NOUN})`,
  '(?:morning|evening|night) (?:star|glory|breeze|dew|view|shade|mist|bliss|shelter)', '(?:kal|कल) ?(?:bhairav\\w*|भैरव)', 'fast food\\w*|fast track|quick mart|call taxi', '(?:aaj|आज) (?:tak|तक) (?:office|building|tower)',
]);
const COME_AGAIN = nfc(['come again(?= \\p{L})']);

const FILLER = nfc([
  'it|this|the|my|parcel|order|package|again|only|also|and|aur|to|on|at|in|by|me|us|mein|ko|ke|se|tak|hi|bhi|toh|ek|baar|bar|bhai|bhaiya|sir|madam|ji|yaar|anna|so|then|or|but',
  'yes|ok|okay|haan|no|sorry|i|you|is|are|a|fine|good|great|will|do|works|suits|best|much|very|theek|thik|accha|first|pehle|pahle|mat|when|there|home|available|courier|boy|delivery|ghar|wapas|mujhe|hai|hain|nahi|nahin|koi',
  'को|में|से|तक|ही|भी|एक|बार|जी|भाई|सर|हाँ|हां|और|मुझे|घर|है|हैं|नहीं|कोई|ठीक|अच्छा|पहले|मत|भैया|भइया|தான்|மட்டும்|சார்|ஒரு|எனக்கு|ஆம்|மேல்|அண்ணா|வேண்டாம்',
]);
const LINKING = nfc(['and|aur|so|then|or|but|और']);
// The customer speaks about themselves or about the last visit.
const SENTENCE = nfc([
  "i (?:am|will|was|want|need|have|can|would|shall|do)|i'm|i'll|we (?:are|were)|will|not|was|were|hoon|hun|rahunga|rahungi|rahenge|hoga|honge|aaya|aayi|gaya|tha|thi",
  'मैं|हूँ|हूं|रहूँगा|रहूंगा|रहूँगी|रहूंगी|रहेंगे|होगा|आया|गया|था|थी|थे|நான்|நாங்கள்|இருப்பேன்|இருப்போம்|இருந்தேன்|வரவில்லை',
]);
// What an address goes on with after a request: a number, a house word, a nearness word.
const ADDRESS_START = /^(?:\d|#|(?:no|h|flat|plot|house|door|shop|room|block|tower|floor|wing|makaan|makan|gali|near|opp|opposite|behind|beside|landmark|address|pin|pincode|my|mera|ghar|new|naya|मकान|फ्लैट|प्लॉट|गली|घर|पता|मेरा|வீடு|வீட்டு|கதவு|எண்|ப்ளாட்|முகவரி)(?![\p{L}\p{M}])|[a-z]{1,2}-?\d)/iu;
// A clause with one of these is about a place, whatever else it says.
const UNIT = /\b(?:flat|house|door|plot|shop|room|no)\.?\s*\d|\b[a-z]{1,2}-?\d{1,4}\b|\b\d{1,4}\/\d{1,4}\b|#\s?\d/i;

const PINCODE = '(?<!\\d)\\d[\\d ]{3,8}\\d(?!\\d)';
// A full stop after "No", "St" or a single letter does not end a clause.
const BREAK = new RegExp(`[,;!?।]+|(?<!\\b(?:no|st|opp|dr|mr|mrs|rd|nr|apt|bldg|smt|sri|[a-z]))\\.(?=\\s|$)|${PINCODE}`, 'giu');

type Kind = 'sure' | 'maybe' | 'weak' | 'filler' | 'name' | 'other';
type Word = { text: string; at: number; kind: Kind; match: number };

function wordsOf(clause: string): Word[] {
  const words: Word[] = [...clause.matchAll(/\S+/g)].map((m) => ({ text: m[0], at: m.index!, kind: 'other', match: -1 }));
  let match = 0;
  const mark = (re: RegExp, kind: Kind, over: Kind[] = ['other']) => {
    for (const m of clause.matchAll(re)) {
      match++;
      for (const w of words) if (w.at < m.index! + m[0].length && w.at + w.text.length > m.index! && over.includes(w.kind)) Object.assign(w, { kind, match });
    }
  };
  mark(NAME, 'name');
  mark(SURE, 'sure');
  mark(MAYBE, 'maybe');
  mark(WEAK, 'weak');
  mark(FILLER, 'filler');
  // "Come Again Bakery", but "come again tomorrow" and "come again Flat 5" are requests.
  for (const m of clause.matchAll(COME_AGAIN)) {
    const next = words.find((w) => w.at > m.index! + m[0].length);
    if (next?.kind === 'other' && !ADDRESS_START.test(clause.slice(next.at))) for (const w of words) if (w.at >= m.index! && w.at < next.at) w.kind = 'name';
  }
  return words;
}

const isCore = (w: Word) => w.kind === 'sure' || w.kind === 'maybe';

const POLITE = /^(?:please|pls|plz|kindly|kripya|thanks|thankyou|thx|shukriya|dhanya\w+|hi+|hey|nandri|vanakkam|कृपया|प्लीज़?|धन्यवाद|शुक्रिया|नमस्कार|நன்றி|வணக்கம்)[^\p{L}\p{M}]*$/iu;

// Runs of request words, as [first, last] word numbers.
function runsOf(words: Word[]): [number, number][] {
  const runs: [number, number][] = [];
  for (let i = 0; i < words.length; i++) {
    if (!isCore(words[i]!) && words[i]!.kind !== 'weak') continue;
    let last = i;
    for (let j = i + 1; j < words.length && words[j]!.kind !== 'other' && words[j]!.kind !== 'name'; j++) if (words[j]!.kind !== 'filler') last = j;
    if (words.slice(i, last + 1).some(isCore)) runs.push([i, last]);
    i = last;
  }
  return runs;
}

// The words to take out of one clause, and the words that ask for something. A doubtful word can be both
// asked for and left in the address.
function requestWords(clause: string, words: Word[]): { out: Set<number>; asked: Set<number> } {
  const out = new Set<number>();
  const asked = new Set<number>();
  const runs = runsOf(words);
  for (const [from, to] of runs) {
    const run = words.slice(from, to + 1);
    const cores = new Set(run.filter(isCore).map((w) => w.match)).size;
    let start = from;
    while (start > 0 && words[start - 1]!.text.search(LINKING) === 0) start--;
    let end = to;
    // "shukriya bhai"
    while (words[end + 1]?.text.match(/^(?:bhai|bhaiya|yaar|ji|madam|anna|भाई|भैया|जी|அண்ணா)$/iu)) end++;
    // "tomorrow to Rose Villa", "thanks bhai": the small words after it go too.
    let next = to + 1;
    while (words[next]?.kind === 'filler') next++;
    const rest = words[next];
    const atName = !rest || rest.kind === 'name' || ADDRESS_START.test(clause.slice(rest.at));
    const linked = words.slice(to + 1, next).some((w) => /^(?:to|at)$/i.test(w.text));
    if (atName || linked) end = next - 1;

    const sure = cores > 1 || run.some((w) => w.kind === 'sure');
    if (!sure) {
      // One doubtful word: a request only alone, or in front of a clear address ("evening Flat 5").
      if (start > 0 || !atName) continue;
    } else if (runs.length === 1 && from === to && !atName && !linked && !POLITE.test(words[from]!.text)) {
      // The only request word of the clause, in front of an unknown one: "Aana Sagar lake", "Soon Valley".
      asked.add(from);
      continue;
    } else if (!atName && end === to && words[to]!.kind === 'maybe') {
      for (let i = start; i <= end; i++) asked.add(i);
      // "today evening Rose Villa": "evening" may belong to the name.
      const match = words[to]!.match;
      while (end >= from && words[end]!.match === match) end--;
    }
    for (let i = start; i <= end; i++) {
      out.add(i);
      asked.add(i);
    }
  }
  return { out, asked };
}

const plain = (text: string) => text.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{M}\p{N}]+$/gu, '');

function unknownWords(words: Word[], out: Set<number>, isPlace: (text: string) => boolean): string[] {
  const unknown: string[] = [];
  let piece: Word[] = [];
  let sent = false;
  for (let i = 0; i <= words.length; i++) {
    if (i < words.length && !out.has(i)) piece.push(words[i]!);
    else {
      const text = piece.map((w) => w.text).join(' ');
      // After "send it to" stands a place, whatever its name.
      if (piece.length && !sent && !/\d/.test(text) && !isPlace(text) && !piece.some((w) => w.kind === 'name')) unknown.push(...piece.map((w) => plain(w.text)));
      piece = [];
      sent = /^(?:to|at)$/i.test(words[i]?.text ?? '');
    }
  }
  return unknown;
}

// "any time tomorrow | is fine": what is left between two cuts, or a cut and the end, and is only small words.
function dropSmallWords(words: Word[], out: Set<number>): void {
  let piece: number[] = [];
  for (let i = 0; i <= words.length; i++) {
    if (i < words.length && !out.has(i)) piece.push(i);
    else {
      if (piece.every((k) => words[k]!.kind === 'filler')) piece.forEach((k) => out.add(k));
      piece = [];
    }
  }
}

const onlySmallWords = (words: Word[]) => words.length > 0 && words.every((w) => w.kind === 'filler');

// `unsure`: words left in the address from a clause that also asked for something, with no sign of a place
// ("Koramangala come today", "Ramesh thanks"). Nobody can tell what they are, so they are asked about too.
export type Split = { address: string; request: string; unsure: string[] };

// `isPlace`: the address detector's test for a clause.
export function splitRequest(text: string, isPlace: (clause: string) => boolean): Split {
  const s = normalize(text);
  let address = '';
  const request: string[] = [];
  const unsure: string[] = [];
  const clause = (part: string) => {
    const words = wordsOf(part);
    const unit = UNIT.test(part);
    if (!unit && (onlySmallWords(words) || part.search(SENTENCE) >= 0)) return void request.push(part);
    const { out, asked } = requestWords(part, words);
    const askedText = words.filter((_, i) => asked.has(i)).map((w) => w.text).join(' ');
    if (out.size === 0) {
      if (askedText) request.push(askedText);
      return void (address += part);
    }
    const left = words.filter((_, i) => !out.has(i));
    // Without a place in it the whole clause is the request, so "kal nahi, parso" keeps its "nahi".
    if (left.every((w) => w.kind === 'filler')) return void request.push(part);
    request.push(unit || isPlace(part) ? askedText : part);
    // A cut inside the clause leaves a comma.
    let cut = false;
    dropSmallWords(words, out);
    unsure.push(...unknownWords(words, out, isPlace));
    for (const [i, w] of words.entries()) {
      if (out.has(i)) cut = true;
      else {
        address += `${cut && i > 0 ? ', ' : ' '}${w.text}`;
        cut = false;
      }
    }
  };
  let at = 0;
  for (const m of s.matchAll(BREAK)) {
    const digits = m[0].replace(/\D/g, '').length;
    if (digits > 7) continue;
    clause(s.slice(at, m.index!));
    address += digits ? ` ${m[0]} ` : ', ';
    at = m.index! + m[0].length;
  }
  clause(s.slice(at));
  return { address: address.replace(/\s+/g, ' ').replace(/\s+,/g, ',').replace(/(?:,\s*)+/g, ', ').replace(/^[\s,]+|[\s,]+$/g, ''), request: request.map((r) => r.trim()).filter(Boolean).join(', '), unsure };
}

// Section 8.5: words in a finished address part that are, or may be, left over from a request.
// `unsure`: the words the split was not sure about.
export function addressDoubts(part: string, unsure: string[] = []): string[] {
  return normalize(part).split(',').flatMap((c) => wordsOf(c).filter((w) => isCore(w) || unsure.includes(plain(w.text))).map((w) => plain(w.text)));
}

// The message without names that hold a day or time word, for the day and time rules.
export function withoutNames(text: string): string {
  return text.replace(NAME, ' ');
}
