// Section 8.7: every row of the table.
import { describe, expect, it } from 'vitest';
import { checkStop } from '../../src/read/stop.ts';

describe('opt_out', () => {
  it.each(['STOP', 'stop!!', 'Stop', 'please, stop', 'stop bhai'])('%j', (m) => expect(checkStop(m)).toBe('opt_out'));

  it.each([
    'stop bhejna band karo',
    'I don’t want to receive your messages',
    'stop messaging me, I never got any parcel',
  ])('%j', (m) => expect(checkStop(m)).toBe('opt_out'));

  it.each(['aaj ke baad message mat karna', 'कल से मैसेज मत भेजो'])('%j: the day belongs to the stop request', (m) => {
    expect(checkStop(m)).toBe('opt_out');
  });
});

describe('ask', () => {
  it('message mat karo, kal subah bhej do: stop and a delivery request', () => {
    expect(checkStop('message mat karo, kal subah bhej do')).toBe('ask');
  });

  it.each(['mat bhejo', 'stop sending it'])('%j: the messages or the parcel?', (m) => expect(checkStop(m)).toBe('ask'));
});

describe('none', () => {
  it.each([
    'You people are useless idiots, stop wasting my time',
    'Pagal ho kya, baar baar message kyun',
    'I never got your message, message nahi aaya tha',
    'bus stop pe hoon, message karo',
    'don’t stop messaging me updates',
    'delivery stop karo',
  ])('%j', (m) => expect(checkStop(m)).toBe('none'));
});

describe('new wordings (reference updated 23 December)', () => {
  it.each([
    'remove me from your list',
    'please remove my number',
    'delete my mobile number',
    'take me off your list',
    'take my number off',
    'mera number hata do',
    'hamara phone number delete karo',
    'contact mat karo',
    'contact na karein',
    'मेरा नंबर हटा दो',
    'संपर्क मत करो',
    'என் நம்பரை நீக்குங்கள்',
    'தொடர்பு கொள்ள வேண்டாம்',
  ])('%j is opt_out', (m) => expect(checkStop(m)).toBe('opt_out'));

  it('"leave me alone": the messages or the parcel?', () => expect(checkStop('leave me alone')).toBe('ask'));

  it.each([
    'my number is wrong, remove it',
    'remove my number and use 98xxx',
    'courier ne contact nahi kiya',
    'mera number hata ke naya dalo',
    'मेरा नंबर हटा कर नया डालो',
  ])('%j stays none', (m) => expect(checkStop(m)).toBe('none'));
});

describe('quit, added to the reference rules on 23 December', () => {
  it.each(['quit texting me', 'please quit sending me these messages', 'quit all the msgs'])('%j', (m) => expect(checkStop(m)).toBe('opt_out'));

  it.each(['i quit my job, message me tomorrow', "don't quit sending messages", 'I will quit office early, deliver at 6'])('%j is none', (m) => {
    expect(checkStop(m)).toBe('none');
  });
});

describe('new wordings (independent review, 26 December)', () => {
  it.each([
    "STOP STOP",
    "stop stop stop!!",
    "STOP",
    "Stop please stop",
    "please stop",
    "stop calling me",
    "Stop contacting me",
    "message anuppa vendam",
    "msg anuppadhinga",
    "message venam",
    "மெசேஜ் அனுப்பாதீங்க",
    "மெசேஜ் அனுப்ப வேணாம்",
    "மெசேஜ் வேணாம்",
    "நிறுத்துங்க",
    "தயவுசெய்து நிறுத்துங்கள்",
    "band karo band karo",
    "बंद करें",
    "बंद कर दीजिए",
    "कृपया बंद कीजिए",
    "band kar dijiye",
    "stop stop message mat karo",
    "niruthunga",
  ])('%j: opt_out', (m) => expect(checkStop(m)).toBe('opt_out'));
  it.each([
    "stop calling me and deliver tomorrow evening",
    "why does the courier not stop calling my office",
    "அனுப்பாதீங்க",
    "anuppa vendam",
    "do not disturb",
    "mujhe pareshan mat karo",
    "मुझे परेशान मत करो",
    "message anuppa vendam, naalai morning deliver pannunga evening",
  ])('%j: ask', (m) => expect(checkStop(m)).toBe('ask'));
  it.each([
    "bus stop ke paas ghar hai",
    "bus stop stop pe hoon",
    "next stop is Andheri",
    "இன்னைக்கு அனுப்பாதீங்க",
    "today anuppa vendam, naalaiku anuppunga",
    "parcel anuppa vendam",
    "பார்சல் அனுப்ப வேண்டாம்",
    "message pannunga",
    "message varala",
    "மெசேஜ் வரவில்லை",
    "மெசேஜ் பண்ணுங்க",
    "don't stop calling me, I will pick up",
    "call me before coming",
    "shop band hai",
    "dukaan band karo tab aana",
    "gate band hai",
    "दुकान बंद है",
    "kal subah bhejo",
    "venam",
    "வேணாம்",
    "I will not stop",
    "call karna band mat karo",
    "phone band tha",
    "फ़ोन बंद था",
    "ok",
    "yes",
    "office band kar diya",
    "ghar band karke jaunga",
    "stop near temple",
    "parcel venam",
    "order cancel pannunga",
  ])('%j: none', (m) => expect(checkStop(m)).toBe('none'));
});
