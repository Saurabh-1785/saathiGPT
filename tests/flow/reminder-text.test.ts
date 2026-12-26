// The reminder puts the open question behind a sentence of its own, so the question must not begin with
// the "Sure." it had as an answer (section 6.3).
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LANGS, type Lang, render } from '../../src/chat/templates.ts';
import { jump, makeWorld } from '../world.ts';

let w: Awaited<ReturnType<typeof makeWorld>>;
beforeEach(async () => {
  w = await makeWorld();
});
afterEach(() => w.end());

const ACK = /Sure\.|Theek hai\.|ठीक है।|சரி\./;
const YES: Record<Lang, string> = { en: 'yes', hinglish: 'haan ji', hi: 'हाँ', ta: 'ஆம்' };

async function reminderAfter(lang: Lang, says: string[]): Promise<{ replies: string[]; reminder: string }> {
  const c = await w.chat({ language: lang === 'hinglish' ? 'hi' : lang, city: lang === 'ta' ? 'Chennai' : 'Pune', name: 'Kavya Raman' });
  await w.db`update conversations set reply_language = ${lang} where id = ${c.conversationId}`;
  const replies: string[] = [];
  for (const text of says) replies.push(...(await c.say(text)));
  jump(61 * 60_000);
  await w.scheduler.runDue();
  const [last] = await w.db<{ template_key: string; body: string }>`select template_key, body from messages where conversation_id = ${c.conversationId} order by seq desc limit 1`;
  expect(last!.template_key).toBe('reminder');
  return { replies, reminder: last!.body };
}

describe('the reminder', () => {
  it.each([...LANGS])('after the question for a day and slot it repeats the question without "Sure.": %s', async (lang) => {
    const { replies, reminder } = await reminderAfter(lang, [YES[lang]]);
    const question = render('ask.day_slot', lang);
    expect(replies).toEqual([question]);
    expect(question).toMatch(ACK);
    expect(reminder).not.toMatch(ACK);
    // The question itself is still there, whole.
    expect(reminder).toContain(question.replace(ACK, '').trim());
  });

  it('a question asked in another language than the reminder loses it too', async () => {
    const c = await w.chat({ language: 'en' });
    await c.say('yes');
    await w.db`update conversations set reply_language = 'hinglish' where id = ${c.conversationId}`;
    jump(61 * 60_000);
    await w.scheduler.runDue();
    const [last] = await w.db<{ body: string }>`select body from messages where conversation_id = ${c.conversationId} order by seq desc limit 1`;
    expect(last!.body).not.toMatch(ACK);
  });

  it('a question that names the day keeps its first sentence', async () => {
    const { replies, reminder } = await reminderAfter('en', ['tomorrow']);
    expect(replies[0]).toMatch(/ works\. Morning, afternoon or evening\?$/);
    expect(reminder).toContain(replies[0]!);
  });

  it('an open confirmation is repeated whole', async () => {
    const { replies, reminder } = await reminderAfter('en', ['tomorrow morning']);
    expect(reminder).toContain(replies[0]!);
  });
});
