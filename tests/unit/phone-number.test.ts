// A phone number written in a way no pattern finds keeps the whole message from the LLM (section 7.1).
import { describe, expect, it } from 'vitest';
import { mayHoldPhone } from '../../src/read/phone-number.ts';

describe('10 digits or more in one message, whatever stands between them', () => {
  it.each([
    '9812345678', 'call 98123 45678', '9.8.1.2.3.4.5.6.7.8', '9 8 1 2 3 4 5 6 7 8', '9-8-1-2-3-4-5-6-7-8', '(98)(12)(34)(56)(78)', '9a8a1a2a3a4a5a6a7a8',
    'my number: 981 then 234 and at the end 5678', '९.८.१.२.३.४.५.६.७.८', '௯ ௮ ௧ ௨ ௩ ௪ ௫ ௬ ௭ ௮', '9\n8\n1\n2\n3\n4\n5\n6\n7\n8', '9\u200b8\u200b1\u200b2\u200b3\u200b4\u200b5\u200b6\u200b7\u200b8',
    'card 4111 1111 1111 1111',
  ])('%j', (text) => expect(mayHoldPhone(text)).toBe(true));

  it.each(['981234567', 'OTP 482913, 28 Dec', 'kal 10 baje ya 11:30', 'DLVC28D10 ka parcel', 'kal bhej do', ''])('not %j', (text) => expect(mayHoldPhone(text)).toBe(false));
});

describe('6 number words or more in a row', () => {
  it.each([
    'nine eight one two three four five six seven eight', 'call me: Nine, Eight, One, Two, Three, Four', 'nine-eight-one-two-three-four', 'double nine eight one triple two three',
    'ninety eight twelve thirty four fifty six', 'nau aath ek do teen chaar paanch chhe saat aath', 'mera number nau, aath, ek, do, teen, char', 'नौ आठ एक दो तीन चार पाँच छह सात आठ', 'नौ आठ एक दो तीन चार पांच छः',
    'नाइन एट वन टू थ्री फोर फाइव', 'ஒன்பது எட்டு ஒன்று இரண்டு மூன்று நான்கு ஐந்து ஆறு ஏழு எட்டு', 'ஒன்பது, எட்டு, ஒண்ணு, ரெண்டு, மூணு, நாலு', 'ombathu ettu onnu rendu moonu naalu anju aaru ezhu ettu',
    // Two languages, and digits between the words.
    'nine aath one do three char', 'nine 8 one 2 three 4 five 6 seven 8',
  ])('%j', (text) => expect(mayHoldPhone(text)).toBe(true));

  it.each([
    'one or two days, three at most', 'ek do din baad', 'char paanch baje', 'nine eight one two three', 'दो तीन दिन बाद भेज दो', 'இரண்டு மூன்று நாள் கழித்து', 'one two three then four five six',
    'do bhej do, de do', 'between 5 and 6, or 7 to 8', '28 12 2026',
  ])('not %j', (text) => expect(mayHoldPhone(text)).toBe(false));
});
