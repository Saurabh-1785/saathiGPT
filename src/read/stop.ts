// STOP rules for section 8.7. They began as spec/reference/stop-rules.mjs and grew after the review of 26 December,
// so this file is the reference now. Returns 'opt_out', 'ask' or 'none'.
// Two mistakes matter: missing a real opt-out (legal), and opting out someone who wants the parcel (permanent).
// So a clear request to stop is never dropped: with a delivery request beside it the result is 'ask', not 'none'.

const MSG = '(?:messag\\w*|mesag\\w*|msgs?|msgs?ing|text(?:s|ing)?|sms|whatsapp\\w*|spam\\w*)';
const MSG_HI = '(?:मैसेज|मेसेज|संदेश|एसएमएस)';
const MSG_TA = '(?:செய்தி|மெசேஜ்|மெசேச|குறுஞ்செய்தி)';

// The whole message is a stop word, with polite words around it.
const STOP_WORD = "(?:stop calling(?: me)?|stop contacting me|stop it|stop all|stop this|stop karo|stop kar do|stop kijiye|stop pannunga|stop|unsubscribe me|unsubscribe|opt ?out|remove me|band kar(?:o|en|ein|iye| do| dijiye)|band kijiye|niruthunga|niruthungal|niruthu|बंद (?:करो|करें|करिए|कीजिए|कर दो|कर दीजिए)|रोको|स्टॉप|ரோகோ|நிறுத்துங்கள்|நிறுத்துங்க|நிறுத்தவும்|நிறுத்து|ஸ்டாப்)";
const POLITE_BEFORE = "(?:please|pls|plz|kindly|ok|hey|sir|bhai|just|कृपया|प्लीज|தயவுசெய்து|ப்ளீஸ்)";
const POLITE_AFTER = "(?:please|pls|plz|now|bhai|yaar|ji|sir|thanks|thank you|प्लीज|ப்ளீஸ்)";
// "STOP", "please stop", "STOP STOP", "stop stop please".
const STOP_WHOLE = new RegExp(`^(?:${POLITE_BEFORE} )*${STOP_WORD}(?: (?:${STOP_WORD}|${POLITE_AFTER}))*$`, 'u');

// "mat bhejo" or "stop sending it": the messages or the parcel?
const STOP_UNCLEAR = /^(?:please )?(?:mat bhejo|mat bhejna|nahi bhejo|mat bhejiye|don'?t send|do not send|stop sending|मत भेजो|मत भेजिए|अब मत भेजो|அனுப்ப வேண்டாம்|அனுப்ப வேணாம்|அனுப்பாதீர்கள்|அனுப்பாதீங்க|anuppa vend?aa?m|anuppa venaa?m|anuppaa?dh?(?:ee|i)nga|leave me alone|(?:stop disturbing|do not disturb|don'?t disturb)(?: me)?|(?:mujhe )?(?:pareshan|disturb) mat (?:karo|kijiye|kariye)|(?:मुझे )?परेशान मत (?:करो|कीजिए|करिए))(?: (?:it|me|this|these|anymore|please))*$/u;

// Clear requests to stop messages. Nothing else in the message can cancel these.
const CLEAR = [
  // not "bus stop pe hoon, message karo" and not "don't stop messaging"
  new RegExp(`(?<!\\b(?:bus|metro|auto|next|last|non|don'?t|do not|not) )\\bstop\\b(?! (?:pe|par|ke|ki|ka|near|par)\\b).{0,20}\\b(?:${MSG}|contacting)\\b`),
  new RegExp(`\\b(?:don'?t|do not|never) (?:please |ever )?(?:${MSG}|contact|ping)\\b`),
  new RegExp(`\\b(?:don'?t|do not) (?:send|want|need|wish)\\b(?: (?:to|me|any|get|receive|see|more|your|these|the|such|a)\\b)*.{0,8}\\b${MSG}\\b`),
  new RegExp(`\\bno more\\b.{0,12}\\b${MSG}\\b`),
  new RegExp(`(?<!\\b(?:don'?t|do not) )\\bquit (?:sending |all |me |the |these |your )*${MSG}\\b`),
  new RegExp(`\\b${MSG}\\b.{0,15}\\b(?:mat|band)\\b.{0,10}\\b(?:kar\\w*|bhej\\w*|kijiye|do)\\b`),
  new RegExp(`\\bmat\\b.{0,12}\\b${MSG}\\b`),
  new RegExp(`\\bband (?:karo|kar do|kijiye|kariye)\\b.{0,20}\\b${MSG}\\b`),
  /\bstop\b.{0,6}\bbhejna\b.{0,8}\bband\b/,
  new RegExp(`${MSG_HI}.{0,14}(?:मत|बंद).{0,12}(?:भेज|कर|कीजिए)`, 'u'),
  new RegExp(`(?:रोको|बंद करो|बंद कीजिए|बंद कर दो|मत भेजो).{0,12}${MSG_HI}`, 'u'),
  new RegExp(`${MSG_TA}.{0,14}(?:அனுப்பாதீ|அனுப்பாதே|அனுப்ப வேண்டாம்|அனுப்ப வேணாம்|நிறுத்த)`, 'u'),
  new RegExp(`\\b${MSG}\\b.{0,14}\\b(?:anupp?a (?:vend?aa?m|venaa?m)|anupp?aa?dh?(?:e|ee|i)(?:nga)?|niruth\\w*)\\b`),
  // "take me off your list", "remove my number", but not "remove my number and use this one"
  /\b(?:remove me from (?:your|this|the)|(?:remove|delete) my (?:(?:phone|mobile|whatsapp) )?number|take (?:me|my (?:(?:phone|mobile|whatsapp) )?number) off)\b(?!.{0,15}\b(?:use|add|update|put|call|new)\b)/,
  /\b(?:mera|hamara) (?:(?:phone|mobile|whatsapp) )?(?:number|no)\b.{0,20}\b(?:hata\w*|delete|remove|nikal\w*)\b(?!.{0,15}\b(?:naya|doosra|dusra|new|dalo|daalo)\b)/,
  /\bcontact (?:mat kar\w*|mat kijiye|na (?:karo|karein|kijiye))\b/,
  /(?:मेरा|हमारा) (?:मोबाइल )?(?:नंबर|नम्बर).{0,20}(?:हटा|डिलीट|निकाल)(?!.{0,15}(?:नया|दूसरा))/u,
  /संपर्क (?:मत कर|मत कीजिए|न (?:करें|करो|कीजिए))/u,
  /(?:என்|எனது) (?:நம்பரை|எண்ணை).{0,15}நீக்க/u,
  /தொடர்பு ?கொள்(?:ள வேண்டாம்|ளாதீர்)/u,
];

// Usually a request to stop, unless it says the message never arrived.
const LIKELY = [
  new RegExp(`\\b${MSG}\\b.{0,12}\\b(?:na|nahi|nahin)\\b.{0,10}\\b(?:karo|karna|bhejo|bhejna|chahiye)\\b`),
  new RegExp(`${MSG_HI}.{0,12}(?:ना|नहीं).{0,10}(?:भेज|कर|चाहिए)`, 'u'),
  new RegExp(`${MSG_TA}.{0,6}(?:வேண்டாம்|வேணாம்)`, 'u'),
  new RegExp(`\\b${MSG}\\b.{0,6}\\b(?:vend?aa?m|venaa?m)\\b`),
];
const NOT_RECEIVED = [
  /\b(?:nahi|nahin|na)\b.{0,12}\b(?:mila|mile|aaya|aya|aata|dekha|dekhe|padha)\b/,
  /(?:नहीं|न).{0,6}(?:मिला|मिले|आया|आए|देखा|देखे|पढ़ा)/u,
  /(?:வரவில்லை|கிடைக்கவில்லை|பார்க்கவில்லை)/u,
];

// A real delivery request beside the stop request: a delivery verb, or both a day and a part of the day.
const DELIVERY_VERB = /\b(?:deliver|bring|come|bhej do|bhej dena|bhej dijiye|aa ?jao|aa ?jana|le aao|laao|de jao|de dena)\b|भेज दो|भेज देना|भेज दीजिए|ले आओ|आ जाओ|आ जाइए|दे जाओ|வாருங்கள்|வாங்க|கொண்டு வா|டெலிவரி செய்/u;
const DAY = /\b(?:today|tomorrow|tmrw|aaj|kal|parso|monday|tuesday|wednesday|thursday|friday|saturday)\b|आज|कल|परसों|இன்று|நாளை/u;
const PART = /\b(?:morning|afternoon|evening|subah|dopahar|shaam|sham)\b|सुबह|दोपहर|शाम|காலை|மதியம்|மாலை/u;

export type StopResult = 'opt_out' | 'ask' | 'none';

export function checkStop(raw: string): StopResult {
  const text = raw.normalize('NFC').toLowerCase().replace(/[’‘]/g, "'")
    .replace(/[^\p{L}\p{M}\p{N}\s']/gu, ' ').replace(/\s+/g, ' ').trim()
    .replace(/\bstop wasting\b/g, 'wasting'); // "stop wasting my time" is a complaint
  if (STOP_WHOLE.test(text)) return 'opt_out';
  if (STOP_UNCLEAR.test(text)) return 'ask';
  const stop = CLEAR.some((r) => r.test(text))
    || (LIKELY.some((r) => r.test(text)) && !NOT_RECEIVED.some((r) => r.test(text)));
  // Calls, not messages, and with something else beside it: ask what they mean.
  if (!stop) return /(?<!\b(?:don'?t|do not) )\bstop calling\b/.test(text) ? 'ask' : 'none';
  const wantsDelivery = DELIVERY_VERB.test(text) || (DAY.test(text) && PART.test(text));
  return wantsDelivery ? 'ask' : 'opt_out';
}
