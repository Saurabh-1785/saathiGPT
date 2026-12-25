// Section 7.4: what the customer asks for is never part of the address, and is still read as a request.
// Each request is put before and after the address, with a full stop, a comma, a new line and nothing
// between them, and next to the house number, the landmark and the pincode.
import { describe, expect, it } from 'vitest';
import { parseAddress } from '../../src/read/address.ts';
import { addressDoubts } from '../../src/read/clauses.ts';
import { readLocal } from '../../src/read/local.ts';

type Want = { offsetDays?: number; weekday?: string; slot?: string };
type Language = { line1: string; near: string; landmark: string; pincode: string; stop: string; requests: [string, Want?][] };

const LANGUAGES: Record<string, Language> = {
  English: {
    line1: 'Door 12, 2nd Main Road', near: 'near Metro station', landmark: 'Metro station', pincode: '560038', stop: '. ',
    requests: [
      ['Come today evening', { offsetDays: 0, slot: 'evening' }],
      ['Today evening please', { offsetDays: 0, slot: 'evening' }],
      ['please deliver it tomorrow morning', { offsetDays: 1, slot: 'morning' }],
      ['send it on Friday afternoon', { weekday: 'friday', slot: 'afternoon' }],
      ['come after 5 pm tomorrow', { offsetDays: 1 }],
      ['Please deliver fast'],
      ['call before coming'],
      ['call me when you reach'],
      ['leave it with the security guard'],
      ['thank you'],
      ['Hi'],
    ],
  },
  Hinglish: {
    line1: 'Flat 5, Sagar Society', near: 'Barista ke paas', landmark: 'Barista', pincode: '110016', stop: '. ',
    requests: [
      ['aaj shaam ko bhej do', { offsetDays: 0, slot: 'evening' }],
      ['kal subah bhejna please', { offsetDays: 1, slot: 'morning' }],
      ['parso dopahar mein aana', { offsetDays: 2, slot: 'afternoon' }],
      ['kal 6 baje ke baad aana', { offsetDays: 1 }],
      ['jaldi bhejo'],
      ['aane se pehle call karna'],
      ['phone kar lena'],
      ['guard ko de dena'],
      ['shukriya bhai'],
    ],
  },
  Hindi: {
    line1: 'मकान नंबर 14, राजेंद्र नगर', near: 'शिव मंदिर के पास', landmark: 'शिव मंदिर', pincode: '800016', stop: '। ',
    requests: [
      ['आज शाम को भेज दो', { offsetDays: 0, slot: 'evening' }],
      ['कल सुबह आना', { offsetDays: 1, slot: 'morning' }],
      ['कृपया परसों दोपहर में भेजिए', { offsetDays: 2, slot: 'afternoon' }],
      ['जल्दी भेजो'],
      ['आने से पहले कॉल करना'],
      ['फ़ोन कर लेना'],
      ['धन्यवाद'],
    ],
  },
  Tamil: {
    line1: 'கதவு எண் 14, காமராஜ் நகர்', near: 'முருகன் கோவில் அருகில்', landmark: 'முருகன் கோவில்', pincode: '641012', stop: '. ',
    requests: [
      ['இன்று மாலை அனுப்புங்கள்', { offsetDays: 0, slot: 'evening' }],
      ['நாளை காலை வாருங்கள்', { offsetDays: 1, slot: 'morning' }],
      ['தயவு செய்து நாளை மறுநாள் மதியம் கொண்டு வாருங்கள்', { offsetDays: 2, slot: 'afternoon' }],
      ['சீக்கிரம் அனுப்புங்கள்'],
      ['வருவதற்கு முன் கால் பண்ணுங்கள்'],
      ['நன்றி'],
      ['வணக்கம்'],
    ],
  },
};

const LAYOUTS: [string, (l: Language) => string][] = [
  ['the pincode last', (l) => `${l.line1}, ${l.near}, ${l.pincode}`],
  ['the landmark last', (l) => `${l.pincode}, ${l.line1}, ${l.near}`],
  ['the street last', (l) => `${l.near}, ${l.pincode}, ${l.line1}`],
];

for (const [name, l] of Object.entries(LANGUAGES)) {
  describe(`${name}: a request next to an address`, () => {
    const separators: [string, string][] = [['a full stop', l.stop], ['a comma', ', '], ['a new line', '\n'], ['nothing', ' ']];
    const rows = l.requests.flatMap(([request, want]) => LAYOUTS.flatMap(([layout, address]) => separators.flatMap(([between, sep]) => [
      [`${request} | after, ${between}, ${layout}`, `${address(l)}${sep}${request}`, want] as const,
      [`${request} | before, ${between}, ${layout}`, `${request}${sep}${address(l)}`, want] as const,
    ])));
    // "leave it with the security guard near Metro station": the guard's place or a landmark? See below.
    it.each(rows.filter(([title]) => title !== 'leave it with the security guard | before, nothing, the street last'))('%s', (_title, text, want) => {
      expect(parseAddress(text)).toEqual({ line1: l.line1, landmark: l.landmark, pincode: l.pincode });
      const r = readLocal(text, { addressChat: true });
      expect(r.address).toEqual({ line1: l.line1, landmark: l.landmark, pincode: l.pincode });
      if (!want) {
        expect(r.day.type).toBe('none');
        expect(r.slot).toBe('none');
        return;
      }
      expect(r.intents).toContain('reschedule');
      if (want.offsetDays !== undefined) expect(r.day).toMatchObject({ type: 'offset', offsetDays: want.offsetDays });
      if (want.weekday) expect(r.day).toMatchObject({ type: 'weekday', weekday: want.weekday });
      if (want.slot) expect(r.slot).toBe(want.slot);
    });
  });
}

describe('real address words stay, and are not read as a day or a time', () => {
  it.each([
    ['Flat 5, MG Road, Come Again Bakery ke paas, 560038', { line1: 'Flat 5, MG Road', landmark: 'Come Again Bakery', pincode: '560038' }],
    ['Flat 5, MG Road. Come Again Bakery ke paas. 560038', { line1: 'Flat 5, MG Road', landmark: 'Come Again Bakery', pincode: '560038' }],
    ['Flat 9, Evening Star Apartments, near SBI ATM, 560038', { line1: 'Flat 9, Evening Star Apartments', landmark: 'SBI ATM', pincode: '560038' }],
    ['Evening Star Apartments, Flat 9, near Morning Glory School, 560038', { line1: 'Evening Star Apartments, Flat 9', landmark: 'Morning Glory School', pincode: '560038' }],
    ['Shop 3, Sunday Market Road, near SBI ATM, 560038', { line1: 'Shop 3, Sunday Market Road', landmark: 'SBI ATM', pincode: '560038' }],
    ['Flat 2, Ram Nagar, Kal Bhairav Mandir ke paas, 110016', { line1: 'Flat 2, Ram Nagar', landmark: 'Kal Bhairav Mandir', pincode: '110016' }],
    ['House 7, Shaniwar Peth, near Friday Bazaar, 411030', { line1: 'House 7, Shaniwar Peth', landmark: 'Friday Bazaar', pincode: '411030' }],
    ['मकान 7, शनिवार पेठ, सोमवार बाजार के पास, 411030', { line1: 'मकान 7, शनिवार पेठ', landmark: 'सोमवार बाजार', pincode: '411030' }],
    ['எண் 27, பாரதி தெரு, கொடுங்கையூர், வரசித்தி விநாயகர் கோவில் அருகில், 600118', { line1: 'எண் 27, பாரதி தெரு, கொடுங்கையூர்', landmark: 'வரசித்தி விநாயகர் கோவில்', pincode: '600118' }],
    ['Flat 4, Sun City Apartments, near Call Centre, 560038', { line1: 'Flat 4, Sun City Apartments', landmark: 'Call Centre', pincode: '560038' }],
    ['No. 18, 7th Main, I Block, opp. St. Mary School, 560034', { line1: 'No. 18, 7th Main, I Block', landmark: 'St. Mary School', pincode: '560034' }],
    ['Flat 5 Market Road, near Fast Food Corner, 560038', { line1: 'Flat 5 Market Road', landmark: 'Fast Food Corner', pincode: '560038' }],
  ])('%s', (text, want) => {
    expect(parseAddress(text)).toEqual(want);
    expect(readLocal(text, { addressChat: true })).toMatchObject({ intents: ['fix_address'], day: { type: 'none' }, slot: 'none' });
  });

  it('next to a real request, only the request is taken out', () => {
    const text = 'Come today evening. Flat 9, Evening Star Apartments, Come Again Bakery ke paas, 560038 please call before coming';
    const r = readLocal(text, { addressChat: true });
    expect(r.address).toEqual({ line1: 'Flat 9, Evening Star Apartments', landmark: 'Come Again Bakery', pincode: '560038' });
    expect(r).toMatchObject({ day: { type: 'offset', offsetDays: 0 }, slot: 'evening' });
    expect(parseAddress('please deliver to Sunday Market Road, Flat 9, near SBI ATM, 560038').line1).toBe('Sunday Market Road, Flat 9');
  });

  it('"come again" is a request when no name follows', () => {
    const r = readLocal('Flat 5, MG Road, near SBI ATM, 560038. Come again tomorrow morning', { addressChat: true });
    expect(r.address).toEqual({ line1: 'Flat 5, MG Road', landmark: 'SBI ATM', pincode: '560038' });
    expect(r).toMatchObject({ day: { offsetDays: 1 }, slot: 'morning' });
  });
});

describe('free wording around an address', () => {
  const A = { line1: 'Flat 2, Hill Road', landmark: 'City Mall', pincode: '400050' };
  it.each([
    'Hello, Flat 2, Hill Road, near City Mall, 400050, thank you so much',
    'Urgent! Flat 2, Hill Road, near City Mall 400050',
    'Flat 2, Hill Road, near City Mall 400050 any time tomorrow is fine',
    'please update my address to Flat 2, Hill Road, near City Mall 400050',
    'Flat 2, Hill Road, near City Mall 400050 mera number 9812345678 hai call kar lena',
    'Flat 2, Hill Road, near City Mall please, 400050',
    'Yes, Flat 2, Hill Road, near City Mall, 400050 ok thanks',
    'Good morning. Flat 2, Hill Road, near City Mall, 400050',
    'Sunday, Flat 2, Hill Road, near City Mall, 400050',
    'Flat 2, Hill Road, near City Mall, 400050. Watchman will take it',
    'bhaiya jaldi bhej dijiye, Flat 2, Hill Road, near City Mall 400050, phone kar dena pehle',
    'Flat 2, Hill Road, near City Mall 400050 raat ko mat aana',
    'அண்ணா நாளைக்கு அனுப்புங்க. Flat 2, Hill Road, near City Mall, 400050 மாலை 5 மணிக்கு மேல்',
    'भैया जल्दी भेज दीजिए, Flat 2, Hill Road, near City Mall 400050, फ़ोन कर देना पहले',
  ])('%s', (text) => expect(parseAddress(text)).toEqual(A));

  it('"landmark none" is an empty landmark, not the word', () => {
    expect(parseAddress('Flat 2, Hill Road, landmark none, 400050')).toEqual({ ...A, landmark: '' });
  });
});

describe('a word nobody can place is reported, so that the customer is asked', () => {
  it.each([
    ['Flat 3, 5th Block, Koramangala come today evening, near Forum Mall, 560034', ['koramangala']],
    ['Flat 3, 5th Block, near Forum Mall, 560034, thanks Ramesh', ['ramesh']],
    ['Flat 3, 5th Block, near Forum Mall, 560034. jaldi zzz bhejo', ['zzz']],
  ])('%s', (text, unsure) => expect(parseAddress(text).unsure).toEqual(unsure));

  it('one day word in front of a name is a request, and stays in the address until the customer is asked', () => {
    const r = readLocal('today Rose Villa, MG Road, near SBI ATM, 560038', { addressChat: true });
    expect(r).toMatchObject({ day: { type: 'offset', offsetDays: 0 }, address: { line1: 'today Rose Villa, MG Road' } });
    expect(addressDoubts('today Rose Villa, MG Road')).toEqual(['today']);
    expect(addressDoubts('Plot 5, Soon Valley society')).toEqual(['soon']);
    expect(addressDoubts('Flat 9, Evening Star Apartments, Sunday Market Road')).toEqual([]);
  });

  it('not when the message says where to send it', () => {
    expect(parseAddress('please deliver to Koramangala 5th Block, Flat 3, 560034').unsure).toBeUndefined();
    expect(parseAddress('send it to Koramangala, Flat 3, 560034').unsure).toBeUndefined();
  });
});

describe('a sentence about the customer is not part of the address', () => {
  it.each([
    'I will be home tomorrow evening. Flat 5, MG Road, near SBI ATM, 560038',
    'Flat 5, MG Road, near SBI ATM, 560038. I will be in office today, so come tomorrow evening',
    'kal shaam ko main ghar pe rahunga, Flat 5, MG Road, near SBI ATM, 560038',
  ])('%s', (text) => {
    const r = readLocal(text, { addressChat: true });
    expect(r.address).toEqual({ line1: 'Flat 5, MG Road', landmark: 'SBI ATM', pincode: '560038' });
    expect(r.slot).toBe('evening');
    expect(r.day).toMatchObject({ offsetDays: 1 });
  });

  it('a day in the past stays in the past', () => {
    const r = readLocal('Flat 5, MG Road, near SBI ATM, 560038. kal koi nahi aaya tha', { addressChat: true });
    expect(r.address).toEqual({ line1: 'Flat 5, MG Road', landmark: 'SBI ATM', pincode: '560038' });
    expect(r.day.type).toBe('none');
  });
});

it('a place that may belong to the instruction is not taken as the landmark, so it is asked for', () => {
  expect(parseAddress('leave it with the security guard near Metro station, 560038, Door 12, 2nd Main Road')).toEqual({ line1: 'Door 12, 2nd Main Road', pincode: '560038' });
});

describe('while the bot waits for one part', () => {
  it('a message that only asks for a delivery gives no landmark and no line1', () => {
    for (const pendingField of ['landmark', 'line1']) {
      const r = readLocal('come today evening', { pendingField, addressChat: true });
      expect(r.address).toBeUndefined();
      expect(r).toMatchObject({ day: { offsetDays: 0 }, slot: 'evening' });
    }
  });

  it('the part is saved without the request', () => {
    expect(readLocal('Lajpat gate, jaldi bhejo', { pendingField: 'landmark', addressChat: true }).address).toEqual({ landmark: 'Lajpat gate' });
    expect(readLocal('Rose Villa\ncome today evening', { pendingField: 'line1', addressChat: true }).address).toEqual({ line1: 'Rose Villa' });
  });
});
