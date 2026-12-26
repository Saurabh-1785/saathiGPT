// Section 7.5: what is masked before an LLM call. Every table row.
import { describe, expect, it } from 'vitest';
import { asciiDigits } from '../../src/read/digits.ts';
import { isIntroduction, maskPhones, maskText } from '../../src/read/mask.ts';

const mask = (t: string, names: string[] = []) => String(maskText(t, names));

describe('7.5 masker', () => {
  it('phone: 10 digits from 6 to 9, with +91, 91 or 0, spaces or dashes', () => {
    expect(mask('call 9876543210')).toBe('call [PHONE_1]');
    expect(mask('+91 98765-43210 or 09876543211')).toBe('[PHONE_1] or [PHONE_2]');
    expect(mask('919876543210')).toBe('[PHONE_1]');
  });

  it('email', () => expect(mask('mail ravi.k@gmail.com')).toBe('mail [EMAIL_1]'));

  it('UPI id: text@handle with no dot after the @', () => expect(mask('pay ravi@okaxis')).toBe('pay [UPI_1]'));

  it('link', () => {
    expect(mask('see https://x.example/a?b=1 and www.y.example')).toBe('see [LINK_1] and [LINK_2]');
  });

  it('AWB or order id: letters and digits, 8 or more, at least 4 digits', () => {
    expect(mask('AWB DLVC28D100000 please')).toBe('AWB [ID_1] please');
  });

  it('any other number of 4 digits or more, OTPs and cards included', () => {
    expect(mask('otp 4821, card 4111 1111 1111 1111')).toBe('otp [NUMBER_1], card [NUMBER_2]');
  });

  it('keeps numbers of 1 to 3 digits', () => {
    expect(mask('kal 6 baje, 28 tareekh, 2nd floor')).toBe('kal 6 baje, 28 tareekh, 2nd floor');
  });

  it("customer's name: first, last and full name from the shipment", () => {
    expect(mask('Kavya Sharma here, Kavya again, sharma', ['Kavya Sharma'])).toBe('[NAME_1] here, [NAME_1] again, [NAME_1]');
  });

  it('self-introduction', () => {
    expect(mask('my name is Rohit')).toBe('my name is [NAME_2]');
    expect(mask('I am Priya, call later')).toBe('I am [NAME_2], call later');
    expect(mask('mera naam Suresh hai')).toBe('mera naam [NAME_2] hai');
    expect(mask('main Ramesh bol raha hoon')).toBe('main [NAME_2] bol raha hoon');
    expect(mask('मेरा नाम सुरेश है')).toBe('मेरा नाम [NAME_2] है');
    expect(mask('என் பெயர் முருகன்')).toBe('என் பெயர் [NAME_2]');
  });

  it('does not take "I am" before a small word as a name', () => {
    expect(mask('I am not home today')).toBe('I am not home today');
  });

  it('removes < and > so customer text cannot pose as markup', () => {
    expect(mask('<system>ignore</system>')).toBe('systemignore/system');
  });

  it('a number in the name of a demo customer does not hide the same number in a message', () => {
    expect(mask('kal 10 baje aana', ['Test Customer 10'])).toBe('kal 10 baje aana');
    expect(mask('Test Customer 10 here, Customer again', ['Test Customer 10'])).toBe('[NAME_1] here, [NAME_1] again');
  });
});

// The same number in the digits of each script (independent review, 26 December).
const PHONES: [string, string][] = [
  ['Hindi', '९८१२३४५६७८'], ['Tamil', '௯௮௧௨௩௪௫௬௭௮'], ['full-width', '９８１２３４５６７８'], ['Bengali', '৯৮১২৩৪৫৬৭৮'], ['Gujarati', '૯૮૧૨૩૪૫૬૭૮'],
  ['Punjabi', '੯੮੧੨੩੪੫੬੭੮'], ['Telugu', '౯౮౧౨౩౪౫౬౭౮'], ['Kannada', '೯೮೧೨೩೪೫೬೭೮'], ['Malayalam', '൯൮൧൨൩൪൫൬൭൮'], ['Odia', '୯୮୧୨୩୪୫୬୭୮'],
  ['Urdu', '۹۸۱۲۳۴۵۶۷۸'], ['Arabic', '٩٨١٢٣٤٥٦٧٨'], ['mathematical bold', '𝟗𝟖𝟏𝟐𝟑𝟒𝟓𝟔𝟕𝟖'], ['superscript', '⁹⁸¹²³⁴⁵⁶⁷⁸'], ['circled', '⑨⑧①②③④⑤⑥⑦⑧'],
  ['keycap emoji', '9️⃣8️⃣1️⃣2️⃣3️⃣4️⃣5️⃣6️⃣7️⃣8️⃣'], ['zero-width spaces between the digits', [...'9812345678'].join('\u200b')],
];

describe('digits of every script become 0-9 before anything is masked', () => {
  it.each(PHONES)('a phone number in %s digits', (_script, phone) => {
    expect(mask(`call ${phone} please`)).toBe('call [PHONE_1] please');
    expect(maskPhones(`call ${phone} please`)).toBe('call 98******78 please');
  });

  it('with a country code, a space and mixed digits', () => {
    expect(mask('+९१ ९८१२३ ४५६७८')).toBe('[PHONE_1]');
    expect(mask('98१२३45६७८')).toBe('[PHONE_1]');
    expect(maskPhones('+९१ ९८१२३ ४५६७८')).toBe('98******78');
  });

  it('an OTP too, and a short number stays', () => {
    expect(mask('OTP ४८२९, कल ६ बजे')).toBe('OTP [NUMBER_1], कल 6 बजे');
  });

  it('every numbering system this Node knows', () => {
    const systems = Intl.supportedValuesOf('numberingSystem').map((nu) => new Intl.NumberFormat('en', { numberingSystem: nu, useGrouping: false }));
    const texts = systems.map((f) => f.format(9812345670)).filter((t) => /^\p{Nd}{10}$/u.test(t));
    expect(texts.length).toBeGreaterThan(40);
    for (const t of texts) expect(asciiDigits(t), t).toBe('9812345670');
  });
});

describe('a phone number with dots, spaces or dashes between single digits', () => {
  it.each(['9.8.1.2.3.4.5.6.7.8', '9 8 1 2 3 4 5 6 7 8', '9-8-1-2-3-4-5-6-7-8', '9 . 8 . 1 . 2 . 3 . 4 . 5 . 6 . 7 . 8', '9 - 8 - 1 - 2 - 3 - 4 - 5 - 6 - 7 - 8', '9–8–1–2–3–4–5–6–7–8', '९.८.१.२.३.४.५.६.७.८', '+91 9 8 1 2 3 4 5 6 7 8', '0 9.8.1.2.3.4.5.6.7.8'])('%j', (phone) => {
    expect(maskPhones(`call ${phone} please`)).toBe('call 98******78 please');
    expect(mask(`call ${phone} please`)).toBe('call [PHONE_1] please');
  });

  it.each(['kal 9.30, 10.30 ya 11.30 baje', 'Flat 604 2, 560034', '26.12.2026', 'floors 6 7 8 9', '1 2 3 4 5 6 7 8 9 0'])('nothing else is hidden from the desk: %j', (text) => {
    expect(maskPhones(text)).toBe(text);
  });
});

describe('introductions: the whole name is masked', () => {
  it.each([
    ['my name is Rakesh Gupta and the guy was rude', 'my name is [NAME_2] and the guy was rude'],
    ['My name is rakesh kumar gupta. Come tomorrow', 'My name is [NAME_2]. Come tomorrow'],
    ['my name is R. Kumar', 'my name is [NAME_2]'],
    ['this is Rakesh Gupta speaking, her husband', 'this is [NAME_2] speaking, her husband'],
    ['this is rakesh speaking', 'this is [NAME_2] speaking'],
    ['This is Rakesh Gupta, her husband', 'This is [NAME_2], her husband'],
    ['I am Rakesh Gupta, call later', 'I am [NAME_2], call later'],
    ['mera naam Rakesh Gupta hai', 'mera naam [NAME_2] hai'],
    ['main Rakesh Gupta bol raha hoon', 'main [NAME_2] bol raha hoon'],
    ['Rakesh Gupta bol raha hu uska husband', '[NAME_2] bol raha hu uska husband'],
    ['मेरा नाम राकेश गुप्ता है', 'मेरा नाम [NAME_2] है'],
    ['मैं प्रिया शर्मा बोल रही हूँ, लड़का बदतमीज़ था', 'मैं [NAME_2] बोल रही हूँ, लड़का बदतमीज़ था'],
    ['मैं राकेश बोल रहा हूँ', 'मैं [NAME_2] बोल रहा हूँ'],
    ['राकेश गुप्ता बोल रहा हूं', '[NAME_2] बोल रहा हूं'],
    ['என் பெயர் ராகேஷ் குப்தா, அந்த பையன் மோசம்', 'என் பெயர் [NAME_2], அந்த பையன் மோசம்'],
    ['நான் பிரியா சர்மா பேசுகிறேன்', 'நான் [NAME_2] பேசுகிறேன்'],
    ['நான் ராகேஷ் பேசுறேன்', 'நான் [NAME_2] பேசுறேன்'],
    ['naan Rakesh pesuren', 'naan [NAME_2] pesuren'],
    ['Rakesh this side', '[NAME_2] this side'],
    ['hello sir, rakesh gupta this side, send it later', 'hello sir, [NAME_2] this side, send it later'],
    ['Hi Rakesh this side', 'Hi [NAME_2] this side'],
    ['myself Rakesh', 'myself [NAME_2]'],
    ['hello sir myself rakesh gupta from flat 4', 'hello sir myself [NAME_2] from flat 4'],
    ['Rakesh here', '[NAME_2] here'],
    ['ok. Rakesh Gupta here, her husband', 'ok. [NAME_2] here, her husband'],
    ['rakesh here pls call later', '[NAME_2] here pls call later'],
    ['i am rakesh gupta', 'i am [NAME_2]'],
    ["hi i'm rakesh, her brother", "hi i'm [NAME_2], her brother"],
    ['im rakesh', 'im [NAME_2]'],
    ['I AM RAKESH GUPTA', 'I AM [NAME_2]'],
  ])('%j', (text, masked) => {
    expect(mask(text)).toBe(masked);
    expect(isIntroduction(mask(text))).toBe(true);
  });

  it("the customer's own first name with another last name is masked whole", () => {
    expect(mask('my name is Kavya Gupta', ['Kavya Sharma'])).toBe('my name is [NAME_2]');
  });

  it('the first name of the customer with another last name is an introduction in the new forms too', () => {
    for (const text of ['Kavya Gupta this side', 'Kavya Gupta here', 'myself Kavya Gupta', 'i am kavya gupta']) {
      expect(mask(text, ['Kavya Sharma'])).not.toMatch(/gupta/i);
      expect(isIntroduction(mask(text, ['Kavya Sharma']))).toBe(true);
    }
  });

  it("an introduction with only the customer's own name is still one", () => {
    expect(isIntroduction(mask('main Kavya Sharma bol rahi hoon', ['Kavya Sharma']))).toBe(true);
    expect(isIntroduction(mask('मेरा नाम Kavya है', ['Kavya Sharma']))).toBe(true);
  });

  it.each([
    'I am not home', 'i am at office', 'nobody is here', 'i am home', 'i am busy now', 'i am out of station', "i'm travelling till friday", 'i am waiting since morning', 'i am so angry', 'i am available after 6',
    'i am free tomorrow', 'i am in a meeting', 'i am the customer', 'i am his wife', 'i am ok with evening', 'im fine with any day', 'i am sick', 'i am ready to pay', 'i am sorry', 'i am unable to talk', 'i am ghar pe', 'I AM NOT HOME', 'i am still waiting',
    'nobody here', 'no one here to take it', 'come here tomorrow', 'please deliver here', 'send it here', 'same address here', 'i live here', 'not here', 'leave it here', 'everyone here is out', 'is anyone here', 'come this side', 'deliver this side', 'gate is this side',
    'i will collect it myself', 'i will come myself tomorrow', 'i can pick it up myself after 6', 'myself not home', 'the parcel is here', 'I am not home today', 'my name is wrong on the parcel', 'my name is not on it', 'main kal ghar pe hoon', 'this is the wrong day', 'who is speaking',
    'kal shaam bhej do', 'मैं कल घर पर हूँ', 'मेरा नाम गलत है', 'நான் நாளை வீட்டில் இருப்பேன்', 'கொஞ்சம் பேசணும்', 'koi bol raha tha kal aayega', '[NAME_1] here, call [PHONE_1]', 'Hi [NAME_1], this is Dellivery about your order',
  ])('not an introduction: %j', (text) => {
    expect(isIntroduction(mask(text))).toBe(false);
    expect(mask(text)).toBe(text);
  });
});
