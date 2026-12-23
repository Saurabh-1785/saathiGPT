// Section 6.1: choosing the language.
import { describe, expect, it } from 'vitest';
import { openingLanguages, replyLanguage } from '../../src/chat/language.ts';
import type { Lang } from '../../src/chat/templates.ts';

const ALL = ['en', 'hinglish', 'hi', 'ta'];

describe('first message', () => {
  it.each([['en', 'Delhi'], ['hi', 'Chennai'], ['ta', 'Mumbai']] as const)('%s on the NDR is used in any city (%s)', (lang, city) => {
    expect(openingLanguages(lang, city, ALL)).toEqual([lang]);
  });

  it.each(['Mumbai', 'Delhi', 'Jaipur', 'Lucknow', 'Patna'])('null in %s: Hindi first, then English', (city) => {
    expect(openingLanguages(null, city, ALL)).toEqual(['hi', 'en']);
  });

  it.each(['Chennai', 'Coimbatore'])('null in %s: Tamil first, then English', (city) => {
    expect(openingLanguages(null, city, ALL)).toEqual(['ta', 'en']);
  });

  it.each(['Bengaluru', 'Pune', 'Hyderabad', 'Kolkata'])('null in %s: English', (city) => {
    expect(openingLanguages(null, city, ALL)).toEqual(['en']);
  });

  it('uses English when the brand does not allow the language', () => {
    expect(openingLanguages('ta', 'Chennai', ['en', 'hi'])).toEqual(['en']);
    expect(openingLanguages(null, 'Chennai', ['en', 'hi'])).toEqual(['en']);
  });
});

describe('later messages follow the customer', () => {
  const r = (text: string, current: Lang = 'en', llmLanguage?: 'en' | 'hinglish' | 'other', brand = ALL) =>
    replyLanguage(text, current, brand, { llmLanguage });

  it('more than half the letters Tamil: ta; Devanagari: hi', () => {
    expect(r('நாளை காலை அனுப்புங்கள்')).toBe('ta');
    expect(r('कल सुबह भेज दीजिए')).toBe('hi');
  });

  it('Roman letters: the LLM label, or Hinglish words when the LLM was skipped', () => {
    expect(r('kal shaam ko bhej dena')).toBe('hinglish');
    expect(r('deliver tomorrow evening please', 'hinglish')).toBe('en');
    expect(r('deliver kal please', 'en', 'en')).toBe('en');
    expect(r('send it tomorrow', 'en', 'hinglish')).toBe('hinglish');
  });

  it.each(['ok', 'yes', 'STOP', '560038', '12'])('no language signal keeps the current one: %j', (t) => {
    expect(r(t, 'hi')).toBe('hi');
  });

  it('an address with no other words keeps the current one', () => {
    expect(replyLanguage('Flat 302, Shanti Apartments, 560038', 'hi', ALL, { addressOnly: true })).toBe('hi');
  });

  it('Tamil in Roman letters gets Tamil', () => {
    expect(r('naalai kaalai')).toBe('ta');
    expect(r('naalaikku saayangaalam anuppunga')).toBe('ta');
  });

  it('another language gets English', () => {
    expect(r('demain matin', 'hi' as never, 'other')).toBe('en');
    expect(r('কাল সকালে')).toBe('en');
  });

  it('a language the brand does not allow gets English', () => {
    expect(r('நாளை காலை', 'en', undefined, ['en', 'hi'])).toBe('en');
  });
});
