// "raat ko mat aana": a time or day the customer says no to is never a wish for it (section 8.2).
import { describe, expect, it } from 'vitest';
import { readLocal } from '../../src/read/local.ts';
import { mergeReads, type ReadResult } from '../../src/read/reader.ts';

const read = (t: string) => readLocal(t, {});
const NONE = { type: 'none' };
const inDays = (offsetDays: number) => ({ type: 'offset', offsetDays });
const weekday = (name: string) => ({ type: 'weekday', weekday: name });

describe('only a negated time or day: nothing is wished for, and it is still a request to answer', () => {
  it.each([
    // English
    "don't come in the evening", 'please do not deliver in the morning', 'not in the evening', 'not tomorrow', "don't come tomorrow",
    'evening is not possible', "morning won't work", "don't come after 8 pm", "don't deliver before 11", "don't send now", 'I will not be home in the morning',
    "I can't take it in the afternoon", "I don't want it in the evening", 'never come at night', 'tomorrow I am not there', "don't come tomorrow evening",
    // Hinglish
    'raat ko mat aana', 'subah mat bhejo', 'mat aana raat ko', 'shaam ko nahi', 'kal mat aana', 'kal nahi', 'dopahar mein mat bhejna please',
    'raat ko ghar pe mat aana', 'subah ya dopahar mat aana', '8 baje ke baad mat aana', 'subah 10 baje mat aana', 'kal subah mat aana', 'kal nahi rahunga',
    'subah main ghar pe nahi rahunga', 'shaam ko nahi chahiye', 'raat ko na aana', 'Sunday ko mat aana', 'abhi mat bhejo',
    // Hindi
    'रात को मत आना', 'सुबह मत भेजो', 'शाम को नहीं', 'कल मत आना', 'दोपहर में मत भेजिए', 'शाम 7 बजे के बाद मत आइए', 'सुबह घर पर नहीं रहूँगा',
    // Tamil
    'இரவு வர வேண்டாம்', 'காலையில் அனுப்ப வேண்டாம்', 'மாலை வராதீர்கள்', 'நாளை வேண்டாம்', 'காலையில் அனுப்பாதீர்கள்', 'நாளை இருக்க மாட்டேன்',
    'kaalaila vara vendam', 'night varaatheenga', 'naalaikku anuppaatheenga',
  ])('%j', (t) => {
    const r = read(t);
    expect(r).toMatchObject({ intents: ['reschedule'], day: NONE, slot: 'none', confidence: 'high' });
    expect(r.hourFrom).toBeUndefined();
    expect(r.hourTo).toBeUndefined();
    expect(r.rejected?.length).toBeGreaterThan(0);
  });
});

describe('what is said beside it still counts', () => {
  it.each([
    // English
    ["don't come tomorrow, come on Monday morning", weekday('monday'), 'morning'],
    ["don't come in the evening, morning is fine", NONE, 'morning'],
    ["don't come in the evening come in the morning", NONE, 'morning'],
    ['tomorrow morning, not in the evening', inDays(1), 'morning'],
    ['tomorrow but not in the evening', inDays(1), 'none'],
    ["come tomorrow but don't come in the evening", inDays(1), 'none'],
    ['morning not evening', NONE, 'morning'],
    ['tomorrow not today', inDays(1), 'none'],
    ['tomorrow any time except the morning', inDays(1), 'none'],
    ["tomorrow morning won't work, evening please", inDays(1), 'evening'],
    ["don't call in the morning, deliver tomorrow afternoon", inDays(1), 'afternoon'],
    ["I won't be home tomorrow, day after tomorrow evening", inDays(2), 'evening'],
    // Hinglish
    ['kal nahi, parso subah', inDays(2), 'morning'],
    ['kal nahi parso subah', inDays(2), 'morning'],
    ['kal mat aana parso subah aana', inDays(2), 'morning'],
    ['kal aana, raat ko mat aana', inDays(1), 'none'],
    ['kal aana raat ko mat aana', inDays(1), 'none'],
    ['raat ko mat aana, subah aana', NONE, 'morning'],
    ['raat ko nahi subah aana', NONE, 'morning'],
    ['kal subah nahi, shaam ko', inDays(1), 'evening'],
    ['kal subah mat aana, parso aana', inDays(2), 'none'],
    ['aaj raat mat aana, kal subah aana', inDays(1), 'morning'],
    ['kal kabhi bhi, bas raat ko mat aana', inDays(1), 'none'],
    ['kal subah ghar pe nahi rahunga, shaam ko aana', inDays(1), 'evening'],
    ['kal nahi rahunga parso subah aana', inDays(2), 'morning'],
    ['subah nahi aaya koi, shaam ko bhejo', NONE, 'evening'],
    ['aaj nahi chahiye, kal shaam bhejna', inDays(1), 'evening'],
    ['subah ke alawa kal kabhi bhi', inDays(1), 'none'],
    // Hindi
    ['कल नहीं, परसों सुबह', inDays(2), 'morning'],
    ['रात को मत आना, सुबह आना', NONE, 'morning'],
    ['कल सुबह नहीं, शाम को भेजिए', inDays(1), 'evening'],
    ['कल मत भेजो, परसों दोपहर में भेजो', inDays(2), 'afternoon'],
    // Tamil
    ['நாளை வேண்டாம், நாளை மறுநாள் காலை வாருங்கள்', inDays(2), 'morning'],
    ['இரவு வர வேண்டாம், காலையில் வாருங்கள்', NONE, 'morning'],
    ['நாளை காலை வேண்டாம், மாலை அனுப்புங்கள்', inDays(1), 'evening'],
    ['naalaikku vara vendam, naalai marunaal kaalaila vaanga', inDays(2), 'morning'],
  ])('%j', (t, day, slot) => {
    expect(read(t)).toMatchObject({ intents: expect.arrayContaining(['reschedule']), day, slot });
    expect(read(t).intents).not.toContain('refuse');
  });
});

describe('what was refused is reported', () => {
  it.each([
    ['raat ko mat aana', [{ slot: 'evening' }]],
    ['kal mat aana', [{ day: inDays(1) }]],
    ['kal subah mat aana', [{ day: inDays(1), slot: 'morning' }]],
    ['subah ya dopahar mat aana', [{ slot: 'morning' }, { slot: 'afternoon' }]],
    ["don't come after 8 pm", [{ slot: 'evening' }]],
  ])('%j', (t, rejected) => expect(read(t).rejected).toEqual(rejected));

  it('and nothing is reported when nothing was', () => {
    for (const t of ['kal subah', 'kal koi nahi aaya tha, parso subah bhejo', 'yes']) expect(read(t).rejected).toBeUndefined();
  });
});

describe('words that look like a no but are not one', () => {
  it.each([
    ['no, evening', NONE, 'evening'],
    ['tomorrow evening no problem', inDays(1), 'evening'],
    ['kal shaam ko aana, late mat karna', inDays(1), 'evening'],
    ['kal subah cancel mat karna', inDays(1), 'morning'],
    ['kal subah aana mat bhoolna', inDays(1), 'morning'],
    ["why don't you come tomorrow evening", inDays(1), 'evening'],
    ['Main ghar pe nahi tha, parso subah theek hai', inDays(2), 'morning'],
    ['cash nahi tha, kal subah aana', inDays(1), 'morning'],
  ])('%j', (t, day, slot) => expect(read(t)).toMatchObject({ day, slot }));

  it.each(['nahi chahiye', "I don't want it", 'order kiya tha, ab nahi chahiye', 'raat ko mat aana, order cancel karo'])('%j is still a refusal', (t) => {
    expect(read(t).intents).toContain('refuse');
    expect(read(t).intents).not.toContain('reschedule');
  });
});

describe('beside an address', () => {
  it('the refused time is no wish, and the address is read', () => {
    const r = readLocal('Flat 302, Shanti Apartments, landmark SBI ATM, 400021, raat ko mat aana', { addressChat: true });
    expect(r).toMatchObject({ day: NONE, slot: 'none', address: { landmark: 'SBI ATM', pincode: '400021' } });
    expect(JSON.stringify(r.address)).not.toMatch(/raat|mat|aana/);
  });
});

describe('Sarvam cannot bring a refused time or day back', () => {
  const sarvam = (o: Partial<ReadResult>): ReadResult => ({ source: 'llm', language: 'hinglish', intents: ['reschedule'], day: { type: 'none' }, slot: 'none', rtoReason: 'none', confidence: 'high', ...o });

  it.each([
    ['raat ko mat aana', { slot: 'evening' }],
    ['raat ko mat aana', { slot: 'any' }],
    ['raat ko mat aana', { hourFrom: 20 }],
    ['kal mat aana', { day: { type: 'offset', offsetDays: 1 } }],
    ['kal subah mat aana', { day: { type: 'offset', offsetDays: 1 }, slot: 'morning' }],
  ] as [string, Partial<ReadResult>][])('%j with %j', (t, o) => {
    const m = mergeReads(read(t), sarvam(o));
    expect(m).toMatchObject({ intents: ['reschedule'], day: NONE, slot: 'none' });
    expect(m.hourFrom).toBeUndefined();
  });

  it('but another time it finds is used', () => {
    expect(mergeReads(read('raat ko mat aana, forenoon is better'), sarvam({ slot: 'morning' }))).toMatchObject({ slot: 'morning' });
  });
});
