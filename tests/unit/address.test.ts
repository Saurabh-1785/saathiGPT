// Sections 7.3 and 7.4: the address detector and the local parser.
import { describe, expect, it } from 'vitest';
import { detectAddress, isNewAddress, mayHoldAddress, parseAddress } from '../../src/read/address.ts';
import { readLocal } from '../../src/read/local.ts';

describe('7.3 detector: any one signal means "address found"', () => {
  it.each([
    ['pincode-like number', '400021'],
    ['pincode-like number with a space', 'it is 4000 21'],
    ['5-digit number', 'pin 40002 hai'],
    ['pincode word', 'pincode bhool gaya'],
    ['pincode word, Hindi', 'पिनकोड क्या है'],
    ['pincode word, Tamil', 'பின்கோடு'],
    ['house word', 'Flat 9 is mine'],
    ['area word', 'Shanti nagar mein'],
    ['house word, Hindi', 'मकान नंबर चौदह'],
    ['house word, Tamil', 'வடக்கு தெரு'],
    ['nearness word', 'near the temple'],
    ['nearness word, Hinglish', 'temple ke paas'],
    ['nearness word, Hindi', 'मंदिर के पास'],
    ['nearness word, Tamil', 'கோவில் அருகில்'],
    ['unit number', 'B-17 hai'],
    ['unit number', 'H32 mein'],
    ['unit number', '12/4 mein'],
    ['unit number', '45, Main'],
    ['unit number', '#27'],
    ['city name', 'I live in Gurgaon'],
    ['city name, Hindi', 'लखनऊ में'],
    ['place word', 'Green park ke saamne'],
    ['place word', 'Sunrise Residency'],
    ['"send it to X"', 'send it to my sister at Lajpat'],
    ['Devanagari digits', 'पिन २२६०१०'],
  ])('%s: %j', (_signal, text) => {
    expect(detectAddress(text)).toBe(true);
  });

  it.each([
    'Haan sahi hai',
    'Yes, correct',
    'Deliver tomorrow in the afternoon please',
    'send it to me tomorrow',
    'bhej do at home',
    'Discount do toh le lunga',
    'kal shaam 6 baje',
    'हाँ, सही है',
    'ஆம், சரி',
  ])('no signal: %j', (text) => {
    expect(detectAddress(text)).toBe(false);
  });
});

describe('7.4 parser', () => {
  it('runs the worked example: date words out, bad pincode, landmark, line1', () => {
    expect(parseAddress('Address galat hai. B-17, Green Park Extension, SBI ATM ke paas, pincode 11001, kal shaam')).toEqual({
      line1: 'B-17, Green Park Extension',
      landmark: 'SBI ATM',
      badPincode: '11001',
    });
  });

  it('takes the last number of 5 to 7 digits as the pincode', () => {
    expect(parseAddress('Flat 302, Shanti Apartments, Sector 21, near SBI ATM, pincode 560038')).toEqual({
      line1: 'Flat 302, Shanti Apartments, Sector 21',
      landmark: 'SBI ATM',
      pincode: '560038',
    });
  });

  it('takes the landmark after near, landmark or opposite, up to the next comma', () => {
    expect(parseAddress('House 14, 2nd Cross, Kamaraj Nagar, landmark Hanuman temple, pin 411021')).toMatchObject({ landmark: 'Hanuman temple', pincode: '411021' });
    expect(parseAddress('Flat 9B, Rose Villa Apartments, 4th Cross, opp City Hospital, 560034')).toEqual({
      line1: 'Flat 9B, Rose Villa Apartments, 4th Cross',
      landmark: 'City Hospital',
      pincode: '560034',
    });
  });

  it('takes the landmark before ke paas, के पास or அருகில், back to the last comma', () => {
    expect(parseAddress('मकान नंबर 14, गली नंबर 3, राजेंद्र नगर, शिव मंदिर के पास, 800016')).toEqual({
      line1: 'मकान नंबर 14, गली नंबर 3, राजेंद्र नगर',
      landmark: 'शिव मंदिर',
      pincode: '800016',
    });
    expect(parseAddress('கதவு எண் 14, காமராஜ் நகர், முருகன் கோவில் அருகில், 641012')).toMatchObject({ landmark: 'முருகன் கோவில்', pincode: '641012' });
  });

  it('reads Devanagari digits in a pincode', () => {
    expect(parseAddress('फ्लैट 7, गोमती नगर, पार्क के सामने, पिनकोड २२६०१०')).toMatchObject({ pincode: '226010', landmark: 'पार्क' });
  });

  it('moves a landmark with a digit and a house word into line1', () => {
    expect(parseAddress('near Gate 2 Road, Lake View, 560038')).toMatchObject({ line1: 'Gate 2 Road, Lake View' });
  });

  it('removes opening phrases', () => {
    expect(parseAddress('Ghar ka address: H-32, Hauz Khas Village, Barista ke paas, pin 110016')).toEqual({
      line1: 'H-32, Hauz Khas Village',
      landmark: 'Barista',
      pincode: '110016',
    });
  });

  it('gives only what it finds', () => {
    expect(parseAddress('Sorry, 411021 hai')).toEqual({ pincode: '411021' });
    expect(parseAddress('near water tank')).toEqual({ landmark: 'water tank' });
    expect(parseAddress('pin is 56003')).toEqual({ badPincode: '56003' });
  });
});

describe('7.4 the parser knows every nearness word the detector knows', () => {
  it.each([
    ['near SBI ATM, Flat 2, 400001', 'SBI ATM'],
    ['opposite City Hospital, Flat 2, 400001', 'City Hospital'],
    ['opp City Hospital, Flat 2, 400001', 'City Hospital'],
    ['behind Shell petrol pump, House 2, 560034', 'Shell petrol pump'],
    ['beside the post office, House 2, 560034', 'the post office'],
    ['next to Big Bazaar, House 2, 560034', 'Big Bazaar'],
    ['landmark Hanuman temple, House 2, 560034', 'Hanuman temple'],
    ['House 2, temple ke paas, 560034', 'temple'],
    ['House 2, temple ke samne, 560034', 'temple'],
    ['House 2, temple ke peeche, 560034', 'temple'],
    ['House 2, temple ke bagal mein, 560034', 'temple'],
    ['घर संख्या 9, बोरिंग रोड, डाकघर के बगल में, 800016', 'डाकघर'],
    ['मकान 2, मंदिर के पीछे, 800016', 'मंदिर'],
    ['மகான் 2, கோவில் பக்கத்தில், 600001', 'கோவில்'],
    ['வீடு 2, கோவில் எதிரில், 600001', 'கோவில்'],
  ])('%j has landmark %j', (t, landmark) => expect(parseAddress(t).landmark).toBe(landmark));

  it('detects every nearness word it can parse', () => {
    for (const t of ['beside the post office', 'next to Big Bazaar', 'temple ke bagal mein', 'डाकघर के बगल में', 'கோவில் பக்கத்தில்']) {
      expect(detectAddress(t), t).toBe(true);
    }
  });
});

describe('7.3 unit numbers with a Hindi or Tamil letter name', () => {
  it.each(['सी-12, अलीगंज', 'बी 4 लाजपत', 'ஏ-5, அண்ணா தெரு'])('%j is an address', (t) => {
    expect(detectAddress(t)).toBe(true);
  });

  it.each(['कल शाम के 4 बजे भेजो', 'परसों सुबह 10 बजे', 'நாளை 5 மணிக்கு வாங்க'])('%j holds no unit number', (t) => {
    expect(detectAddress(t)).toBe(false);
  });

  it.each([
    ['सी-12, अलीगंज, हनुमान मंदिर के सामने, 226001', { line1: 'सी-12, अलीगंज', landmark: 'हनुमान मंदिर', pincode: '226001' }],
    ['बी 4, लाजपत नगर, 110024', { line1: 'बी 4, लाजपत नगर', pincode: '110024' }],
    ['ஏ-5, அண்ணா தெரு, 600040', { line1: 'ஏ-5, அண்ணா தெரு', pincode: '600040' }],
  ])('%j gives line1 with the unit number', (t, want) => {
    expect(parseAddress(t)).toEqual(want);
  });
});

describe('7.4 step 3: any opening phrase that ends in address, pata, पता or முகவரி with is, hai or a colon', () => {
  it.each([
    ['correct address is Flat 702, Prestige Towers, Residency Road, opposite Cotton School, 560038', 'Flat 702, Prestige Towers, Residency Road'],
    ['mera naya pata hai B-4, Lajpat Nagar, metro station ke paas, 110024', 'B-4, Lajpat Nagar'],
    ['My new delivery address is: House 12, MG Road, 411001', 'House 12, MG Road'],
    ['मेरा नया पता है सी-12, अलीगंज, 226001', 'सी-12, अलीगंज'],
    ['என் புது முகவரி: எண் 5, பாரதி தெரு, 600040', 'எண் 5, பாரதி தெரு'],
  ])('%j', (t, line1) => {
    expect(parseAddress(t).line1).toBe(line1);
  });

  it('keeps a line that only mentions the word later', () => {
    expect(parseAddress('Flat 9, Address Towers, MG Road, 560001').line1).toBe('Flat 9, Address Towers, MG Road');
  });
});

describe('place words that only keep a message from the LLM (independent review, 26 December)', () => {
  it.each([
    'ग्राम रामपुर पोस्ट बेलवा जिला गोरखपुर', 'गाँव में', 'गांव रामपुर', 'पोस्ट ऑफिस वाली', 'ज़िला सीवान', 'तहसील सदर', 'थाना सदर', 'दूसरी मंज़िल', 'तीसरी मंजिल', 'शांति अपार्टमेंट', 'गांधी चौक', 'चौराहे पर',
    'लाल बिल्डिंग', 'ब्लॉक सी', 'प्लॉट वाला', 'पतली लेन', 'सब्ज़ी मार्केट', 'बड़ा बाज़ार', 'मेन रोड', 'सड़क किनारे', 'शास्त्री मोहल्ले में',
    'மூன்றாவது மாடி', 'மாடியில் இருக்கோம்', 'சாந்தி அபார்ட்மெண்ட்', 'காந்தி ரோடு', 'மெயின் ரோட்டில்', 'கிராமம் கீழப்பட்டி', 'கிராமத்தில்', 'மதுரை மாவட்டம்', 'தாலுகா மேலூர்', 'தபால் மேலூர்', 'பெரிய கட்டிடம்', 'பிளாக் சி', 'பிளாட் வாங்கினோம்',
    'சின்ன சந்து', 'மார்க்கெட்ல', 'கீழ வீதி',
    'gaon Rampur post Belwa zila Gorakhpur', 'village Rampur', 'jila Siwan', 'district Madurai', 'tehsil Sadar', 'teesri manzil', 'Gandhi chauk', 'sabzi mandi', 'main sadak', 'gramam Melur', 'moonavathu maadi', 'Melur taluk',
  ])('kept from the LLM: %j', (text) => expect(mayHoldAddress(text)).toBe(true));

  it.each([
    'kal post lunch', 'postpone kar do', 'पोस्टपोन कर दो', 'इंस्टाग्राम पर देखा', 'instagram pe dekha', '500 gram ka packet', 'ले लेना', 'पैसे का लेन-देन', 'मैं ले लूँगा', 'என் மனைவி வாங்குவாள்', 'இணையதளம் வேலை செய்யவில்லை', 'ஆன்லைன்ல கட்டிடலாமா?', 'பணம் கட்டிட்டேன்',
    'kal shaam bhej do', 'Haan sahi hai', 'हाँ, सही है', 'ஆம், சரி',
  ])('not a place: %j', (text) => expect(mayHoldAddress(text)).toBe(false));

  it('what detectAddress finds is kept from the LLM too', () => {
    for (const t of ['400021', 'Flat 9 is mine', 'मकान नंबर चौदह', 'near the temple']) expect(mayHoldAddress(t)).toBe(true);
  });

  it.each([
    ['मैं गाँव में हूँ, 3 दिन बाद भेजना', 3], ['main gaon mein hoon, 3 din baad bhejna', 3], ['नीचे मार्केट में हूँ, कल भेजना', 1], ['நான் கிராமத்தில் இருக்கிறேன், நாளை அனுப்புங்கள்', 1],
  ])('is no new address, and the day is read: %j', (text, offsetDays) => {
    expect(isNewAddress(text)).toBe(false);
    expect(detectAddress(text)).toBe(/market/i.test(text));
    const r = readLocal(text, {});
    expect(r.address).toBeUndefined();
    expect(r.intents).toEqual(['reschedule']);
    expect(r.day).toMatchObject({ type: 'offset', offsetDays });
  });

  it('"पता नहीं" (I do not know) beside a place word stays what it was: no address', () => {
    expect(readLocal('गाँव में हूँ, पता नहीं कब आऊँगा', {}).intents).not.toContain('fix_address');
  });
});
