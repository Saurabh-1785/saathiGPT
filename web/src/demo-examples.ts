// Example first replies for /demo, one per failure reason and language. Every sandbox customer is
// in Mumbai (docs/tms-findings.md, check 11), and the sandbox serves pincode 400050 (Bandra West).
// tests/demo-examples.test.ts plays each one through the real engine.

export const MUMBAI_PINCODE = '400050';

export const DEMO_REASONS = ['CUSTOMER_NOT_REACHABLE', 'ADDRESS_ISSUE', 'FUTURE_DELIVERY_REQUESTED', 'COD_NOT_READY', 'CUSTOMER_REFUSED'] as const;
export type DemoReason = (typeof DEMO_REASONS)[number];

// null: not set in the TMS. Sandbox customers are in Mumbai, so the chat opens in Hindi and
// English, and the example is in Hinglish.
export const DEMO_LANGUAGES = ['en', 'hi', 'ta', null] as const;
export type DemoLang = (typeof DEMO_LANGUAGES)[number];
type Key = 'en' | 'hi' | 'ta' | 'hinglish';

const key = (lang: DemoLang): Key => lang ?? 'hinglish';

const ADDRESS: Record<Key, string> = {
  en: `Flat 204, Sea Breeze Apartments, Hill Road, Bandra West, near Mehboob Studio, ${MUMBAI_PINCODE}`,
  hinglish: `Flat 204, Sea Breeze Apartments, Hill Road, Bandra West, Mehboob Studio ke paas, ${MUMBAI_PINCODE}`,
  hi: `फ्लैट 204, सी ब्रीज़ अपार्टमेंट, हिल रोड, बांद्रा वेस्ट, मेहबूब स्टूडियो के पास, ${MUMBAI_PINCODE}`,
  ta: `ப்ளாட் 204, சீ ப்ரீஸ் அபார்ட்மெண்ட், ஹில் ரோடு, பாந்த்ரா வெஸ்ட், மெஹ்பூப் ஸ்டுடியோ அருகில், ${MUMBAI_PINCODE}`,
};

// "Tomorrow", or "the day after" when tomorrow is a Sunday, the one day the courier never comes.
const TOMORROW: Record<Key, [string, string]> = {
  en: ['Tomorrow', 'Day after tomorrow'],
  hinglish: ['kal', 'parso'],
  hi: ['कल', 'परसों'],
  ta: ['நாளை', 'நாளை மறுநாள்'],
};

const EVENING: Record<Key, string> = { en: '{day} evening please', hinglish: '{day} shaam ko bhej do', hi: '{day} शाम को भेज दीजिए', ta: '{day} மாலை அனுப்புங்கள்' };
const AFTERNOON: Record<Key, string> = { en: '{day} afternoon is fine', hinglish: '{day} dopahar theek hai', hi: '{day} दोपहर ठीक है', ta: '{day} மதியம் சரி' };

const ONLINE: Record<Key, string> = {
  en: 'I will pay online',
  hinglish: 'online pay kar dunga',
  hi: 'मैं ऑनलाइन पेमेंट करूँगा',
  ta: 'நான் ஆன்லைனில் பணம் செலுத்துகிறேன்',
};

const RETURN: Record<Key, string> = {
  en: 'I do not want it, please return it',
  hinglish: 'nahi chahiye, wapas bhej do',
  hi: 'मुझे नहीं चाहिए, वापस भेज दीजिए',
  ta: 'எனக்கு வேண்டாம், திருப்பி அனுப்புங்கள்',
};

// `todayWeekday`: 0 for Sunday, in India.
export function exampleReply(reason: DemoReason, lang: DemoLang, todayWeekday: number): string {
  const k = key(lang);
  const day = TOMORROW[k][(todayWeekday + 1) % 7 === 0 ? 1 : 0];
  if (reason === 'ADDRESS_ISSUE') return ADDRESS[k];
  if (reason === 'COD_NOT_READY') return ONLINE[k];
  if (reason === 'CUSTOMER_REFUSED') return RETURN[k];
  return (reason === 'FUTURE_DELIVERY_REQUESTED' ? AFTERNOON : EVENING)[k].replace('{day}', day);
}

export function weekdayInIndia(at: Date): number {
  return new Date(at.getTime() + 330 * 60_000).getUTCDay();
}
