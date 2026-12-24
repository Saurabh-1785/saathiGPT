// Section 6 and 8.6: all keys in all languages, the same variables, and no money promises.
import { describe, expect, it } from 'vitest';
import { hasMoneyWord } from '../src/rules/outgoing.ts';
import { ADDRESS_PROBLEM, formatDay, LANGS, MULTI_LINE, PAGE_TEXT, PARTS, placeholders, render, renderLine, renderOpening, slotName, TEXT, type TemplateKey } from '../src/chat/templates.ts';

const keys = Object.keys(TEXT) as TemplateKey[];
const MONEY_ALLOWED = new Set(['reply.money', 'reply.money_short']);
const AMOUNT_ALLOWED = new Set(['open.cod', 'confirm.prepaid', 'confirm.multi', 'reply.order_info']);

describe('templates', () => {
  it('has every key of section 6', () => {
    for (const k of [
      'open.not_reachable', 'open.future', 'open.address', 'open.cod', 'open.refused', 'open.not_ordered',
      'ask.day_slot', 'ask.slot', 'ask.slot_sunday', 'ask.slot_too_far', 'ask.slot_today_gone', 'ask.day', 'ask.address',
      'ask.missing_address_parts', 'pin.wrong_length', 'pin.not_served', 'pin.other_city',
      'confirm.reattempt', 'confirm.address', 'confirm.prepaid', 'confirm.rto', 'confirm.multi', 'confirm.sunday',
      'confirm.too_far', 'confirm.slot_passed', 'done.reattempt', 'done.address', 'done.prepaid', 'done.rto', 'write.noted',
      'reply.money', 'reply.money_short', 'reply.off_topic', 'reply.abuse', 'stop.done', 'ask.stop_or_cancel',
      'ask.stop_or_deliver', 'reminder', 'handoff.customer', 'ask.after_no', 'reply.unclear', 'reply.order_info',
      'reply.courier_never_came', 'resolved.already', 'reply.thanks',
    ]) {
      expect(keys).toContain(k);
    }
  });

  it.each(keys)('%s has all four languages with the same variables', (k) => {
    const want = placeholders(TEXT[k].en);
    for (const lang of LANGS) {
      expect(TEXT[k][lang].length).toBeGreaterThan(0);
      expect(placeholders(TEXT[k][lang])).toEqual(want);
    }
  });

  it('holds no "(N)" marker in any text', () => {
    for (const k of keys) for (const lang of LANGS) expect(TEXT[k][lang]).not.toContain('(N)');
  });

  it('has every chat page text in all four languages, and the header says "Automated assistant"', () => {
    for (const row of Object.values(PAGE_TEXT)) for (const lang of LANGS) expect(row[lang].length).toBeGreaterThan(0);
    for (const lang of LANGS) expect(PAGE_TEXT.assistant[lang]).toContain('Automated assistant');
  });

  it('shows the city in Hindi or Tamil script when the address detector knows it, and in English otherwise', () => {
    const vars = (city: string) => ({ line1: 'Flat 1, Test Road', landmark: 'SBI ATM', city, pincode: '600028' });
    expect(render('confirm.address', 'ta', vars('Chennai'))).toContain('சென்னை 600028');
    expect(render('confirm.address', 'ta', vars('Chennai'))).not.toContain('Chennai');
    expect(render('confirm.address', 'hi', vars('Mumbai'))).toContain('मुंबई 600028');
    expect(render('confirm.address', 'hi', vars('bangalore'))).toContain('बेंगलुरु 600028');
    expect(renderLine('address', 'ta', vars('Hyderabad'))).toContain('ஹைதராபாத் 600028');
    // Not in the detector's list for that script: English.
    expect(render('confirm.address', 'hi', vars('Coimbatore'))).toContain('Coimbatore 600028');
    expect(render('confirm.address', 'ta', vars('Pune'))).toContain('Pune 600028');
    expect(render('confirm.address', 'ta', vars('Ooty'))).toContain('Ooty 600028');
    // English and Hinglish keep the TMS name.
    expect(render('confirm.address', 'en', vars('Chennai'))).toContain('Chennai 600028');
    expect(render('confirm.address', 'hinglish', vars('Mumbai'))).toContain('Mumbai 600028');
  });

  it('has money words only in reply.money and reply.money_short', () => {
    for (const k of keys) for (const lang of LANGS) expect(hasMoneyWord(TEXT[k][lang]), `${k} ${lang}`).toBe(MONEY_ALLOWED.has(k));
    for (const table of [ADDRESS_PROBLEM, PARTS, MULTI_LINE, PAGE_TEXT]) {
      for (const row of Object.values(table)) for (const lang of LANGS) expect(hasMoneyWord(row[lang])).toBe(false);
    }
  });

  it('has amounts only in open.cod, confirm.prepaid, confirm.multi, done.multi and reply.order_info', () => {
    for (const k of keys) for (const lang of LANGS) if (TEXT[k][lang].includes('₹')) expect(AMOUNT_ALLOWED, `${k} ${lang}`).toContain(k);
    for (const k of ['open.cod', 'confirm.prepaid', 'reply.order_info'] as const) for (const lang of LANGS) expect(TEXT[k][lang]).toContain('₹');
    for (const lang of LANGS) expect(MULTI_LINE.prepaid[lang]).toContain('₹');
  });

  it('never asks an either/or question in a confirmation', () => {
    for (const k of keys.filter((x) => x.startsWith('confirm.'))) expect(TEXT[k].en).toMatch(/Reply YES/);
  });
});

describe('render', () => {
  it('fills the variables', () => {
    expect(render('confirm.reattempt', 'en', { day: 'tomorrow, Thu 24 Dec', slot: 'evening' })).toBe(
      'Shall I book delivery for tomorrow, Thu 24 Dec, evening? Reply YES to confirm.',
    );
  });

  it('fills variables with digits in their names, like {line1}', () => {
    expect(placeholders(TEXT['confirm.address'].en)).toContain('line1');
    expect(render('confirm.address', 'en', { line1: 'Flat 2', landmark: 'SBI ATM', city: 'Mumbai', pincode: '400002' })).toBe(
      'Please check: Flat 2, near SBI ATM, Mumbai 400002. Is this correct? Reply YES to update it.',
    );
  });

  it('leaves out the landmark phrase when there is none', () => {
    expect(render('confirm.address', 'en', { line1: 'Flat 2', landmark: '', city: 'Mumbai', pincode: '400002' })).toBe(
      'Please check: Flat 2, Mumbai 400002. Is this correct? Reply YES to update it.',
    );
  });

  it('refuses a missing variable', () => {
    expect(() => render('confirm.reattempt', 'en', { day: 'x' })).toThrow(/slot/);
  });

  it('cleans filled values: links and control characters out, 120 characters at most', () => {
    const out = render('open.not_reachable', 'en', { name: 'Kavya', brand: 'boAt', item: `Earbuds https://evil.example ${'x'.repeat(200)}` });
    expect(out).not.toContain('https://');
    expect(out).toMatch(/\(Earbuds x+\)/);
    expect(out.match(/\(([^)]*)\)/)![1]!.length).toBeLessThanOrEqual(120);
  });

  it('changes only the greeting for a formal brand', () => {
    expect(render('open.not_reachable', 'en', { name: 'Kavya', brand: 'boAt', item: 'Earbuds' }, 'formal')).toMatch(/^Dear Kavya, this is Dellivery/);
    expect(render('open.not_reachable', 'hi', { name: 'कव्या', brand: 'boAt', item: 'Earbuds' }, 'formal')).toMatch(/^नमस्ते कव्या जी, /);
    expect(render('reminder', 'hinglish', { name: 'Kavya', brand: 'boAt', open_question: 'Kis din?' }, 'formal')).toMatch(/^Dear Kavya,/);
  });
});

describe('{day} and {slot}', () => {
  const today = '2026-12-23';
  it.each([
    ['en', '2026-12-24', 'tomorrow, Thu 24 Dec'],
    ['hinglish', '2026-12-24', 'kal, Thu 24 Dec'],
    ['hi', '2026-12-24', 'कल, गुरुवार 24 दिसंबर'],
    ['ta', '2026-12-24', 'நாளை, வியாழன் 24 டிசம்பர்'],
    ['en', '2026-12-23', 'today, Wed 23 Dec'],
    ['hinglish', '2026-12-25', 'parso, Fri 25 Dec'],
    ['en', '2026-12-26', 'Sat 26 Dec'],
    ['hi', '2026-12-28', 'सोमवार 28 दिसंबर'],
  ] as const)('%s %s is %j', (lang, date, want) => {
    expect(formatDay(date, today, lang)).toBe(want);
  });

  it.each([
    ['en', 'morning'], ['hinglish', 'subah'], ['hi', 'सुबह'], ['ta', 'காலை'],
  ] as const)('%s morning is %s', (lang, want) => expect(slotName('morning', lang)).toBe(want));
});

describe('openings', () => {
  const vars = { name: 'Kavya', brand: 'boAt', item: 'Earbuds', cod: '499', address_problem: 'x' };
  const ONLINE = /online|ऑनलाइन|ஆன்லைன/iu;

  it.each(LANGS)('open.cod with prepaid off drops the online payment sentence and still asks for a day (%s)', (lang) => {
    const off = renderOpening('open.cod', lang, vars, { prepaid: false });
    expect(off).not.toMatch(ONLINE);
    expect(off).toContain(render('ask.day_slot', lang).split(/(?<=[.।?])\s+/u).slice(1).join(' '));
    expect(off).toContain('₹499');
    expect(off).toMatch(/STOP/);
  });

  it.each(LANGS)('open.cod with prepaid on is the full text (%s)', (lang) => {
    expect(renderOpening('open.cod', lang, vars, { prepaid: true })).toBe(render('open.cod', lang, vars));
  });

  it('an unknown reason drops the second sentence of open.not_reachable', () => {
    const text = renderOpening('open.not_reachable', 'en', vars, { prepaid: true, unknownReason: true });
    expect(text).not.toContain('could not reach you');
    expect(text).toContain('Which day suits you');
  });
});
