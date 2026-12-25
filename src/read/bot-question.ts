// "Are you a bot?" (section 11.6). It is answered in code, never by the LLM. This file finds the question
// and gives back the rest of the message, which is then read as if it had been sent alone.
//
// A robot can also be the parcel. So "bot" counts only where the customer asks about the writer: next to
// "you", or in a question about "this" that ends right after the word. "is this a robot?" is the question;
// "is this a robot vacuum?" and "parcel mein robot hai kya" are not.

const B = '(?<![\\p{L}\\p{M}\\p{N}])';
const E = '(?![\\p{L}\\p{M}\\p{N}])';
const END = '(?=\\s*(?:$|[?.!,;।]))';
const START = '(?<=^|[?.!,;।]\\s*)';

// After "you" also words that nobody uses for a product in the parcel.
const BOT = '(?:chat ?bot|robot|bot)';
const YOU_BOT = `(?:${BOT}|robo|machine|computer|ai|automated(?: (?:system|assistant|reply|message))?)`;
const THIS_BOT = `(?:${BOT}|ai|automated(?: (?:system|assistant|reply|message|chat))?)`;
// "are you a robot vacuum seller?"
const NOT_PRODUCT = '(?! (?:vacuum|vaccum|cleaner|mop|toy|kit|car|company|seller|shop|store|brand)s?\\b)';
const HUMAN = '(?:human(?: being)?|person|insaan|insan|aadmi|इंसान|आदमी)';
const IS = '(?:ho|hain|hai|he|हो|हैं|है)';
const JUST = '(?:(?:really|just|only|actually|sirf|koi|ek|एक|कोई|सिर्फ) )*';
// "or a human?", "or what", "kya", "right"
const OR_HUMAN = `(?:,? (?:or|ya|या) ${JUST}(?:an? )?(?:real |asli )?(?:${HUMAN}|what)(?: ${IS})?${E})?`;
const TAG = `(?:,? (?:kya|na|right|क्या|ना)${E})*`;

const HI_BOT = '(?:चैट ?बॉट|रोबोट|रोबो|बॉट|मशीन)';
const TA_BOT = '(?:ரோபோ(?:வா|ட்டா| ?தானா)|(?:சாட் ?)?(?:பாட்|போட்)டா|இயந்திரமா|மெஷினா)';

const QUESTIONS = [
  // English
  `${B}(?:are|r) (?:you|u) ${JUST}(?:an? )?(?:(?:real )?${HUMAN} or (?:an? )?)?${YOU_BOT}${E}${NOT_PRODUCT}${OR_HUMAN}${TAG}`,
  `${B}(?:you(?:'re| are|)|u r|u are|u) ${JUST}(?:an? )?${YOU_BOT}(?:,? (?:right|na|aren'?t you)${E}|(?=\\s*\\?))`,
  `${B}(?:is|are) (?:this|it|that) ${JUST}(?:an? )?(?:(?:real )?${HUMAN} or (?:an? )?)?${THIS_BOT}(?: (?:replying|talking|answering|writing))?${OR_HUMAN}${END}`,
  `${B}am i ${JUST}(?:talking|speaking|chatting|texting) (?:to|with) (?:an? )?(?:(?:real )?${HUMAN} or (?:an? )?)?${YOU_BOT}${E}${NOT_PRODUCT}${OR_HUMAN}${TAG}`,
  // Hinglish
  `${B}(?:kya )?(?:aap|ap|tum|tu)(?: log)? ${JUST}(?:(?:asli |real )?${HUMAN} (?:${IS} )?ya ${JUST})?${YOU_BOT}(?: toh? nahi)?(?: ${IS}${E}|${END})${OR_HUMAN}${TAG}`,
  `${B}${HUMAN} (?:${IS} )?ya ${JUST}${BOT}(?: ${IS}${E}|${END})${TAG}`,
  `${B}${BOT} (?:ho|hain)(?: (?:kya|na|aap|tum)${E})*${END}`,
  `${B}${BOT} (?:ho|hain) (?:kya|na)${E}`,
  `${START}(?:kya )?${BOT} se baat ho rahi hai(?: kya)?${END}`,
  `${B}kya (?:ye|yeh|yah) ${JUST}${BOT} hai(?: kya)?${END}`,
  `${B}(?:ye|yeh|yah) ${JUST}${BOT} hai(?: kya${END}|(?=\\s*\\?))`,
  `${START}${BOT} hai kya${END}`,
  `${B}kya (?:main|mai|hum) ${JUST}${BOT} se baat kar\\w*(?: (?:raha|rahi|rahe))?(?: (?:hoon|hun|hu|hai|hain))?${E}`,
  // Hindi
  `${B}(?:क्या )?(?:आप|तुम|तू) ${JUST}(?:${HUMAN} (?:${IS} )?या ${JUST})?${HI_BOT}(?: ${IS}${E}|${END})${OR_HUMAN}${TAG}`,
  `${B}क्या (?:मैं|हम) ${JUST}${HI_BOT} से बात कर (?:रहा|रही|रहे) (?:हूँ|हूं|हैं)${E}`,
  `${B}${HI_BOT} (?:हो|हैं)(?: (?:क्या|ना)${E}|${END})`,
  `${B}क्या (?:यह|ये) ${JUST}${HI_BOT} है(?: क्या)?${END}`,
  `${B}(?:यह|ये) ${JUST}${HI_BOT} है(?: क्या${END}|(?=\\s*\\?))`,
  // Tamil: the question is in the ending, "ரோபோவா"
  `${B}(?:நீங்கள்|நீங்க|நீ|இது) (?:மனிதரா |மனுஷனா )?(?:ஒரு )?${TA_BOT}${E}`,
  `${START}${TA_BOT}${END}`,
  `${B}(?:neenga|neengal|nee|idhu|ithu) (?:oru )?(?:ro)?bot[ -]?(?:ah?|aa|va|thana|dhana)${E}`,
].map((source) => new RegExp(source.normalize('NFC'), 'iu'));

// Words that say nothing by themselves around the question. A yes is not one of them.
const FILLERS = new RegExp(
  `${B}(?:hi|hello|hey|ok|okay|ach?cha|arre|arey|bhai|yaar|sir|madam|ji|please|pls|plz|so|but|and|wait|just|really|tell me|kya|na|batao|sach|अरे|भाई|जी|सर|नमस्ते|हेलो|क्या|बताओ|சார்|ஹலோ|சொல்லுங்கள்)${E}`.normalize('NFC'),
  'giu',
);
const ONLY_BOT = new RegExp(`^(?:${BOT}|${HI_BOT})$`.normalize('NFC'), 'iu');

const EDGE = /^[\s.,!?;:।-]+|[\s.,!?;:।-]+$/gu;
const trimmed = (text: string) => text.replace(EDGE, '');

// Null when the message does not ask it. `text` is normalized (src/read/words.ts).
export function withoutBotQuestion(text: string): string | null {
  let left = text;
  let found = false;
  // Asked twice, or in two ways, it is still one question.
  for (let i = 0; i < 3; i++) {
    const m = QUESTIONS.map((re) => re.exec(left)).find((x) => x !== null);
    if (!m) break;
    found = true;
    left = [trimmed(left.slice(0, m.index)), trimmed(left.slice(m.index + m[0].length))].filter(Boolean).join('. ');
  }
  const meaning = trimmed(left.replace(FILLERS, ' ')).replace(/[.,!?;:।]/gu, ' ').trim();
  if (!found) return ONLY_BOT.test(meaning) ? '' : null;
  return meaning === '' ? '' : trimmed(left);
}
