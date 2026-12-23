// Sections 7.3 and 7.4: the address detector and the local parser.
import { describe, expect, it } from 'vitest';
import { detectAddress, parseAddress } from '../../src/read/address.ts';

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
