// The name a visitor types on /demo (section 9.5), and how it looks in the first message.
import { describe, expect, it } from 'vitest';
import { openingText } from '../../src/chat/opening.ts';
import { LANGS } from '../../src/chat/templates.ts';
import { demoNameProblem } from '../../src/rules/demo-name.ts';

describe('the demo name', () => {
  it.each(['Test Customer', 'Test Customer 1', 'Customer 12345', 'T1', "O'Brien-Rao Jr. 2", 'मीना 2', 'மீனா 3', 'x'.repeat(60)])('accepts %j', (name) => {
    expect(demoNameProblem(name)).toBeNull();
  });

  it.each(['Test 123456', '9876543210', 'Asha 98765 43210', '1a2b3c4d5e6', 'मीना १२३४५६'])('refuses 6 or more digits in total: %j', (name) => {
    expect(demoNameProblem(name)).toMatch(/at most 5 digits/);
  });

  it('says what is wrong with other names', () => {
    for (const name of ['', '   ', 'x'.repeat(61)]) expect(demoNameProblem(name)).toMatch(/1 to 60/);
    for (const name of ['<b>Asha</b>', 'asha@example.com', 'Asha\nRao', '{brand}']) expect(demoNameProblem(name)).toMatch(/only letters, digits/i);
  });
});

describe('a name with digits in the first message', () => {
  const opening = (name: string, lang: (typeof LANGS)[number], reason: string) =>
    openingText({ reason, remark: null, lang, name, brand: 'Wakefit', item: 'Pillow', cod: 399, tone: 'friendly', prepaid: true }).text;
  const HELLO = { en: 'Hi', hinglish: 'Hi', hi: 'नमस्ते', ta: 'வணக்கம்' };
  const REASONS = ['CUSTOMER_NOT_REACHABLE', 'ADDRESS_ISSUE', 'FUTURE_DELIVERY_REQUESTED', 'CUSTOMER_REFUSED', 'COD_NOT_READY'];

  it.each(LANGS)('%s: greets by the first name, as for any customer, and the rest of the text is the same', (lang) => {
    for (const reason of REASONS) {
      expect(opening('Test Customer 1', lang, reason)).toBe(opening('Test Customer', lang, reason));
      expect(opening('Test Customer 1', lang, reason).startsWith(`${HELLO[lang]} Test, `)).toBe(true);
      expect(opening('Customer1 Rao', lang, reason)).toBe(opening('Asha Rao', lang, reason).replace('Asha', 'Customer1'));
    }
  });
});
