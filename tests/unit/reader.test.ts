// Section 7.1: the order of checks, and when the LLM may see a message.
import { describe, expect, it, vi } from 'vitest';
import { readLocal } from '../../src/read/local.ts';
import type { MaskedText } from '../../src/read/mask.ts';
import { normalize } from '../../src/read/words.ts';

const readLocalFor = (t: string) => readLocal(normalize(t), {});
import { mergeReads, readMessage, type LlmReader, type ReadResult } from '../../src/read/reader.ts';

const llmAnswer: ReadResult = {
  source: 'llm', language: 'en', intents: ['reschedule'], day: { type: 'offset', offsetDays: 1 },
  slot: 'evening', rtoReason: 'none', confidence: 'high',
};

function spyLlm(answer: ReadResult | null = llmAnswer) {
  const seen: string[] = [];
  const llm: LlmReader = vi.fn(async (masked: MaskedText) => {
    seen.push(String(masked));
    return { result: answer, call: null };
  });
  return { llm, seen };
}

describe('7.1 order of checks', () => {
  it('1. STOP: opt out, no LLM', async () => {
    const { llm, seen } = spyLlm();
    const r = await readMessage('STOP', { customerNames: [] }, llm);
    expect(r.route).toBe('stop');
    expect(r.stop).toBe('opt_out');
    expect(r.result.intents).toEqual(['opt_out']);
    expect(seen).toEqual([]);
  });

  it('1. STOP "ask" becomes stop_or_cancel_unclear, no LLM', async () => {
    const { llm, seen } = spyLlm();
    const r = await readMessage('mat bhejo', { customerNames: [] }, llm);
    expect(r.result.intents).toEqual(['stop_or_cancel_unclear']);
    expect(seen).toEqual([]);
  });

  it('2. an address: the local reader handles the whole message, the LLM never sees it', async () => {
    const { llm, seen } = spyLlm();
    const r = await readMessage('Flat 302, Shanti Apartments, near SBI ATM, 560038, kal shaam', { customerNames: [] }, llm);
    expect(r.route).toBe('local');
    expect(r.hasAddress).toBe(true);
    expect(r.result).toMatchObject({ source: 'local', address: { pincode: '560038' }, day: { offsetDays: 1 }, slot: 'evening' });
    expect(seen).toEqual([]);
  });

  it('3. waiting for an address part: local, even with no keyword', async () => {
    const { llm, seen } = spyLlm();
    const r = await readMessage('Lajpat, second lane', { customerNames: [], pendingField: 'address' }, llm);
    expect(r.route).toBe('local');
    expect(r.hasAddress).toBe(true);
    expect(seen).toEqual([]);
  });

  it.each([
    'my name is Rakesh, he will come once the kids are back', 'this is Rakesh speaking, once the kids are back', 'main Rakesh bol raha hoon, baad mein dekhte hain',
    'मेरा नाम राकेश है, बाद में देखते हैं', 'मैं प्रिया शर्मा बोल रही हूँ, बाद में देखते हैं', 'என் பெயர் ராகேஷ், பிறகு பார்க்கலாம்', 'நான் பிரியா பேசுகிறேன், பிறகு பார்க்கலாம்',
    'are you a bot? main Rakesh bol raha hoon, baad mein dekhte hain',
  ])('3. somebody says who they are: the local reader handles it, the LLM never sees it: %j', async (t) => {
    const { llm, seen } = spyLlm();
    const r = await readMessage(t, { customerNames: ['Priya Sharma'] }, llm);
    expect(r.route).toBe('local');
    expect(r.hasAddress).toBe(false);
    expect(seen).toEqual([]);
  });

  it('3. an introduction with a request: the local reader reads the request', async () => {
    const { llm, seen } = spyLlm();
    const r = await readMessage('main Rakesh bol raha hoon, kal shaam bhej do', { customerNames: [] }, llm);
    expect(r.result).toMatchObject({ source: 'local', intents: ['reschedule'], day: { offsetDays: 1 }, slot: 'evening' });
    expect(seen).toEqual([]);
  });

  it.each(['ग्राम रामपुर, बाद में देखते हैं', 'gaon mein hoon, baad mein dekhte hain', 'நாங்கள் கிராமத்தில் இருக்கிறோம், பிறகு பார்க்கலாம்'])(
    '2. a place word: the LLM never sees it, now or as history, and it is no new address: %j', async (t) => {
      const { llm, seen } = spyLlm();
      const r = await readMessage(t, { customerNames: [] }, llm);
      expect(r.route).toBe('local');
      expect(r.hasAddress).toBe(true);
      expect(r.result.address).toBeUndefined();
      expect(r.result.intents).not.toContain('fix_address');
      expect(seen).toEqual([]);
    });

  it.each(['yes', 'nahi', 'HELP', 'shaam', 'மாலை'])('4. plain yes, no, HELP or a bare slot word is handled in code: %j', async (t) => {
    const { llm, seen } = spyLlm();
    const r = await readMessage(t, { customerNames: [] }, llm);
    expect(r.route).toBe('code');
    expect(r.result.source).toBe('code');
    expect(seen).toEqual([]);
  });

  it('6. anything else is masked, then sent to the LLM', async () => {
    const { llm, seen } = spyLlm();
    const r = await readMessage('Kavya here, mail kavya@example.com, send it day after tomorrow', { customerNames: ['Kavya Sharma'] }, llm);
    expect(r.route).toBe('llm');
    expect(r.result.source).toBe('llm');
    expect(seen).toEqual(['[NAME_1] here, mail [EMAIL_1], send it day after tomorrow']);
  });

  it.each([
    'call 9876543210, send it day after tomorrow', '9.8.1.2.3.4.5.6.7.8 par baat karo, baad mein dekhte hain', 'nine eight one two three four five six seven eight, send it day after tomorrow',
    'are you a bot? call nine eight one two three four five six seven eight', 'நண்பர் எண் ஒன்பது எட்டு ஒன்று இரண்டு மூன்று நான்கு ஐந்து ஆறு, பிறகு பார்க்கலாம்',
  ])('3. it may hold a phone number: the local reader handles it, the LLM never sees it: %j', async (t) => {
    const { llm, seen } = spyLlm();
    const r = await readMessage(t, { customerNames: [] }, llm);
    expect(r.route).toBe('local');
    expect(r.hasAddress).toBe(false);
    expect(seen).toEqual([]);
  });

  it('3. single digits with spaces look like a pincode to the address detector, which keeps them from the LLM as well', async () => {
    const { llm, seen } = spyLlm();
    expect((await readMessage('ask my wife on 9 8 1 2 3 4 5 6 7 8 once the kids are back', { customerNames: [] }, llm)).route).toBe('local');
    expect(seen).toEqual([]);
  });

  it.each(['Rakesh this side, once the kids are back', 'myself Rakesh, once the kids are back', 'Rakesh here, once the kids are back', 'i am rakesh gupta, once the kids are back'])(
    '3. more ways to say who somebody is: the LLM never sees it: %j', async (t) => {
      const { llm, seen } = spyLlm();
      expect((await readMessage(t, { customerNames: ['Priya Sharma'] }, llm)).route).toBe('local');
      expect(seen).toEqual([]);
    });

  it.each(['I am not home, once the kids are back', 'nobody is here, once the kids are back'])('6. no introduction, so it is read as before: %j', async (t) => {
    const { llm, seen } = spyLlm();
    expect((await readMessage(t, { customerNames: ['Priya Sharma'] }, llm)).route).toBe('llm');
    expect(seen).toEqual([t]);
  });

  it('6. with no LLM (LLM_MODEL=off) the local reader answers', async () => {
    const r = await readMessage('Was in a meeting. tmrw evng pls', { customerNames: [] }, null);
    expect(r.route).toBe('local');
    expect(r.result).toMatchObject({ source: 'local', intents: ['reschedule'], day: { offsetDays: 1 }, slot: 'evening' });
  });

  it('6. merge rule 4: when the LLM gives no answer, the local result is used as it is', async () => {
    const { llm, seen } = spyLlm(null);
    const r = await readMessage('Was in a meeting. tmrw once the kids are back', { customerNames: [] }, llm);
    expect(seen).toHaveLength(1);
    expect(r.route).toBe('local');
    expect(r.result).toEqual(readLocalFor('Was in a meeting. tmrw once the kids are back'));
  });

  it('6. when the LLM says an address is present, the message is treated as an address from then on', async () => {
    const { llm } = spyLlm({ ...llmAnswer, addressPresent: true });
    const r = await readMessage('deliver it where my sister lives', { customerNames: [] }, llm);
    expect(r.hasAddress).toBe(true);
    expect(r.possibleAddressLeak).toBe(true);
    expect(r.result.source).toBe('local');
  });

  it('always gives the masked text for messages.body_masked', async () => {
    const r = await readMessage('call 9876543210', { customerNames: [] }, null);
    expect(String(r.masked)).toBe('call [PHONE_1]');
  });
});

describe('7.1 row 5: the local reader goes first', () => {
  it.each([
    ['one intent with every detail it needs', 'kal shaam bhej do'],
    ['one intent with every detail it needs, Tamil', 'நாளை மாலை அனுப்புங்கள்'],
    ['a refusal with its reason', 'I did not order this'],
    ['no word the local reader does not know: a bare day', 'kal'],
    ['no word the local reader does not know: a day and a verb', 'parso bhej do'],
  ])('%s, %j: no LLM call', async (_n, text) => {
    const { llm, seen } = spyLlm();
    const r = await readMessage(text, { customerNames: [] }, llm);
    expect(seen).toEqual([]);
    expect(r.route).toBe('local');
    expect(r.llmCall).toBeNull();
  });

  it.each([
    ['only fillers', 'please sir'],
    ['only fillers and a verb, with no day or time', 'bhej do please'],
    ['a detail is missing and a word is unknown', 'tmrw once the kids are back'],
    ['no intent found', 'deliver it where my sister lives'],
    ['two intents', 'haan bhai, but shaam ko'],
  ])('%s, %j: the LLM is asked', async (_n, text) => {
    const { llm, seen } = spyLlm();
    await readMessage(text, { customerNames: [] }, llm);
    expect(seen).toHaveLength(1);
  });

  it('the merged answer is marked as read by the LLM', async () => {
    const { llm } = spyLlm({ ...llmAnswer, day: { type: 'offset', offsetDays: 2 }, slot: 'afternoon' });
    const r = await readMessage('tmrw once the kids are back', { customerNames: [] }, llm);
    expect(r.route).toBe('llm');
    // The local reader found "tmrw"; Sarvam only adds the slot.
    expect(r.result).toMatchObject({ source: 'llm', intents: ['reschedule'], day: { type: 'offset', offsetDays: 1 }, slot: 'afternoon' });
  });
});

describe('7.1 row 6: merging the local result and Sarvam', () => {
  const none: ReadResult['day'] = { type: 'none' };
  const local = (o: Partial<ReadResult>): ReadResult => ({ source: 'local', language: 'en', intents: ['unclear'], day: none, slot: 'none', rtoReason: 'none', confidence: 'low', ...o });
  const sarvam = (o: Partial<ReadResult>): ReadResult => ({ source: 'llm', language: 'en', intents: ['unclear'], day: none, slot: 'none', rtoReason: 'none', addressPresent: false, confidence: 'high', ...o });

  describe('rule 1: a value the local reader found always stays; Sarvam only fills what is empty', () => {
    it('never overrides a day', () => {
      const m = mergeReads(local({ intents: ['reschedule'], day: { type: 'offset', offsetDays: 1 } }), sarvam({ intents: ['reschedule'], day: { type: 'weekday', weekday: 'saturday' } }));
      expect(m.day).toEqual({ type: 'offset', offsetDays: 1 });
    });

    it('never overrides a slot', () => {
      const m = mergeReads(local({ intents: ['reschedule'], slot: 'morning' }), sarvam({ intents: ['reschedule'], slot: 'evening' }));
      expect(m.slot).toBe('morning');
    });

    it('never overrides an hour', () => {
      const m = mergeReads(local({ intents: ['reschedule'], hourFrom: 18 }), sarvam({ intents: ['reschedule'], hourFrom: 10, hourTo: 12 }));
      expect(m.hourFrom).toBe(18);
      expect(m.hourTo).toBe(12);
    });

    it('never overrides an intent', () => {
      const m = mergeReads(local({ intents: ['reschedule'], day: { type: 'offset', offsetDays: 1 } }), sarvam({ intents: ['refuse', 'reschedule'], rtoReason: 'does_not_want' }));
      expect(m.intents).toEqual(['reschedule']);
      const p = mergeReads(local({ intents: ['reschedule'], day: { type: 'offset', offsetDays: 1 } }), sarvam({ intents: ['pay_online', 'reschedule'] }));
      expect(p.intents).toEqual(['reschedule']);
    });

    it('never overrides a refusal reason', () => {
      const m = mergeReads(local({ intents: ['refuse'], rtoReason: 'not_ordered' }), sarvam({ intents: ['refuse'], rtoReason: 'does_not_want' }));
      expect(m.rtoReason).toBe('not_ordered');
    });

    it('fills what the local reader left empty', () => {
      const m = mergeReads(local({}), sarvam({ intents: ['refuse'], rtoReason: 'not_ordered' }));
      expect(m).toMatchObject({ source: 'llm', intents: ['refuse'], rtoReason: 'not_ordered' });
      const d = mergeReads(local({ intents: ['reschedule'], day: { type: 'offset', offsetDays: 1 } }), sarvam({ intents: ['reschedule'], slot: 'afternoon', hourFrom: 13 }));
      expect(d).toMatchObject({ intents: ['reschedule'], day: { type: 'offset', offsetDays: 1 }, slot: 'afternoon', hourFrom: 13 });
    });

    it('a day or time that only Sarvam found is a request for it', () => {
      const m = mergeReads(local({ intents: ['wants_delivery'] }), sarvam({ intents: ['reschedule'], day: { type: 'calendar', dayOfMonth: 25 } }));
      expect(m.intents).toEqual(['wants_delivery']);
      expect(m.day).toEqual({ type: 'calendar', dayOfMonth: 25 });
      const g = mergeReads(local({ intents: ['greeting'] }), sarvam({ intents: ['greeting', 'reschedule'], slot: 'evening' }));
      expect(g.intents).toEqual(['greeting', 'reschedule']);
    });

    it.each([['want_human'], ['already_received']] as const)('but not next to %s', (intent) => {
      const m = mergeReads(local({ intents: [intent] }), sarvam({ intents: [intent], day: { type: 'offset', offsetDays: 1 }, slot: 'evening' }));
      expect(m.intents).toEqual([intent]);
    });
  });

  describe('rule 2: already_received counts only when it is the only intent', () => {
    it('dropped next to refuse', () => {
      const m = mergeReads(local({}), sarvam({ intents: ['refuse', 'already_received'], rtoReason: 'not_ordered' }));
      expect(m.intents).toEqual(['refuse']);
    });

    it('dropped next to a delivery request', () => {
      const m = mergeReads(local({}), sarvam({ intents: ['already_received', 'reschedule'], day: { type: 'offset', offsetDays: 1 } }));
      expect(m.intents).toEqual(['reschedule']);
    });

    it('kept when it is the only intent', () => {
      expect(mergeReads(local({}), sarvam({ intents: ['already_received'] })).intents).toEqual(['already_received']);
    });
  });

  describe('rule 3: Sarvam\'s confirm_yes counts only under section 8.1', () => {
    const yesStart = local({ intents: ['confirm_yes', 'unclear'] });

    it('a yes the local reader was unsure of becomes a plain yes only on Sarvam\'s plain yes', () => {
      expect(mergeReads(yesStart, sarvam({ intents: ['confirm_yes'] })).intents).toEqual(['confirm_yes']);
    });

    it('not with low confidence', () => {
      expect(mergeReads(yesStart, sarvam({ intents: ['confirm_yes', 'unclear'], confidence: 'low' })).intents).not.toEqual(['confirm_yes']);
    });

    it('not with a slot: a yes with new details', () => {
      expect(mergeReads(yesStart, sarvam({ intents: ['confirm_yes', 'reschedule'], slot: 'evening' })).intents).toEqual(['confirm_yes', 'reschedule']);
    });

    it('no plain yes from Sarvam when the local reader found another intent', () => {
      const m = mergeReads(local({ intents: ['ask_money'] }), sarvam({ intents: ['confirm_yes'] }));
      expect(m.intents).toEqual(['ask_money']);
    });
  });
});

describe('8.7 and 11.5: an opt-out that only Sarvam found', () => {
  it('opt_out as the only intent, high confidence: opt out', async () => {
    const { llm } = spyLlm({ ...llmAnswer, intents: ['opt_out'], day: { type: 'none' }, slot: 'none' });
    const r = await readMessage('enough of these pings, I am done', { customerNames: [] }, llm);
    expect(r.stop).toBe('opt_out');
    expect(r.route).toBe('llm');
  });

  it.each([
    ['with a delivery request beside it', { intents: ['opt_out', 'reschedule'] as const, confidence: 'high' as const }],
    ['with low confidence', { intents: ['opt_out'] as const, day: { type: 'none' as const }, slot: 'none' as const, confidence: 'low' as const }],
    ['with another intent beside it', { intents: ['opt_out', 'abuse'] as const, day: { type: 'none' as const }, slot: 'none' as const, confidence: 'high' as const }],
  ])('%s: ask, never opt out', async (_n, o) => {
    const { llm } = spyLlm({ ...llmAnswer, ...o, intents: [...o.intents] });
    const r = await readMessage('enough of these pings, I am done', { customerNames: [] }, llm);
    expect(r.stop).toBe('ask');
  });

  it('no opt-out from Sarvam: nothing changes', async () => {
    const { llm } = spyLlm();
    const r = await readMessage('enough of these pings, I am done', { customerNames: [] }, llm);
    expect(r.stop).toBe('none');
  });
});
