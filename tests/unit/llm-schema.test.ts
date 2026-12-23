// Section 7.6: the JSON schema, the Zod check, and the 8.1 rule for Sarvam's confirm_yes.
import { describe, expect, it } from 'vitest';
import { LABEL_SCHEMA, parseLabels, toReadResult } from '../../src/llm/schema.ts';

const none = { type: 'none', offset_days: null, weekday: 'none', day_of_month: null, month: null };
const base = {
  language: 'hinglish', intents: ['reschedule'], day: { ...none, type: 'offset', offset_days: 1 }, slot: 'evening',
  hour_from: 18, hour_to: null, rto_reason: 'none', address_present: false, confidence: 'high',
};
const json = (o: object) => JSON.stringify(o);

describe('7.6 JSON schema', () => {
  it('lists every required field and allows no others', () => {
    expect(LABEL_SCHEMA.required).toEqual(['language', 'intents', 'day', 'slot', 'hour_from', 'hour_to', 'rto_reason', 'address_present', 'confidence']);
    expect(LABEL_SCHEMA.additionalProperties).toBe(false);
    expect(LABEL_SCHEMA.properties.intents.items.enum).toHaveLength(18);
  });
});

describe('7.6 Zod check', () => {
  it('accepts a good answer', () => {
    expect(parseLabels(json(base))).not.toBeNull();
  });

  it('lower-cases every enum value first', () => {
    const l = parseLabels(json({ ...base, language: 'Hinglish', intents: ['RESCHEDULE'], slot: 'Evening', confidence: 'HIGH' }));
    expect(l?.language).toBe('hinglish');
    expect(l?.intents).toEqual(['reschedule']);
  });

  it.each([
    ['not JSON', '{"language": "en"'],
    ['no intents', json({ ...base, intents: [] })],
    ['five intents', json({ ...base, intents: ['reschedule', 'abuse', 'greeting', 'off_topic', 'unclear'] })],
    ['an unknown intent', json({ ...base, intents: ['book_now'] })],
    ['hour 24', json({ ...base, hour_from: 24 })],
    ['hour -1', json({ ...base, hour_to: -1 })],
    ['day of month 32', json({ ...base, day: { ...none, type: 'calendar', day_of_month: 32 } })],
    ['month 13', json({ ...base, day: { ...none, type: 'calendar', day_of_month: 5, month: 13 } })],
    ['offset with no offset_days', json({ ...base, day: { ...none, type: 'offset' } })],
    ['weekday with no weekday', json({ ...base, day: { ...none, type: 'weekday' } })],
    ['calendar with no day_of_month', json({ ...base, day: { ...none, type: 'calendar', month: 12 } })],
    ['a missing field', json({ ...base, confidence: undefined })],
    ['an extra field', json({ ...base, reply: 'Sure, booked!' })],
  ])('rejects %s', (_name, text) => {
    expect(parseLabels(text)).toBeNull();
  });
});

describe('labels to ReadResult', () => {
  it('maps the fields', () => {
    const r = toReadResult(parseLabels(json(base))!);
    expect(r).toMatchObject({
      source: 'llm', language: 'hinglish', intents: ['reschedule'], day: { type: 'offset', offsetDays: 1 },
      slot: 'evening', hourFrom: 18, rtoReason: 'none', addressPresent: false, confidence: 'high',
    });
    expect(r.hourTo).toBeUndefined();
  });

  it('maps weekday and calendar days', () => {
    const wd = toReadResult(parseLabels(json({ ...base, day: { ...none, type: 'weekday', weekday: 'monday' } }))!);
    expect(wd.day).toEqual({ type: 'weekday', weekday: 'monday' });
    const cal = toReadResult(parseLabels(json({ ...base, day: { ...none, type: 'calendar', day_of_month: 28, month: 12 } }))!);
    expect(cal.day).toEqual({ type: 'calendar', dayOfMonth: 28, month: 12 });
  });
});

describe('8.1 Sarvam confirm_yes is a plain yes only when alone, high, and with no day, slot or address', () => {
  const yes = { ...base, intents: ['confirm_yes'], day: none, slot: 'none', hour_from: null };

  it('alone, high confidence, no details: a plain yes', () => {
    expect(toReadResult(parseLabels(json(yes))!).intents).toEqual(['confirm_yes']);
  });

  it('low confidence: not a plain yes', () => {
    expect(toReadResult(parseLabels(json({ ...yes, confidence: 'low' }))!).intents).not.toEqual(['confirm_yes']);
  });

  it('with a slot ("haan, but shaam ko"): yes with new details, not a plain yes', () => {
    const r = toReadResult(parseLabels(json({ ...yes, slot: 'evening' }))!);
    expect(r.intents).toEqual(['confirm_yes', 'reschedule']);
  });

  it('with a day: yes with new details', () => {
    const r = toReadResult(parseLabels(json({ ...yes, day: { ...none, type: 'offset', offset_days: 2 } }))!);
    expect(r.intents).toEqual(['confirm_yes', 'reschedule']);
  });

  it('with an hour: yes with new details', () => {
    expect(toReadResult(parseLabels(json({ ...yes, hour_from: 18 }))!).intents).toEqual(['confirm_yes', 'reschedule']);
  });

  it('with an address: not a plain yes', () => {
    expect(toReadResult(parseLabels(json({ ...yes, address_present: true }))!).intents).not.toEqual(['confirm_yes']);
  });

  it('with another intent: left as it is, which is already not a plain yes', () => {
    expect(toReadResult(parseLabels(json({ ...yes, intents: ['confirm_yes', 'ask_money'] }))!).intents).toEqual(['confirm_yes', 'ask_money']);
  });
});
