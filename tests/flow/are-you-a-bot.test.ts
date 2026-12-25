// Section 11.6 through the engine: the answer, the open question, a request beside it, and when to be silent.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LANGS, render } from '../../src/chat/templates.ts';
import * as q from '../../src/db/queries.ts';
import { makeWorld } from '../world.ts';

let w: Awaited<ReturnType<typeof makeWorld>>;
beforeEach(async () => {
  w = await makeWorld();
});
afterEach(async () => {
  expect(w.fake.limitBreaks).toEqual([]);
  await w.end();
});

const chat = (o: Parameters<typeof w.chat>[0] = {}) => w.chat({ city: 'Delhi', language: 'en', ...o });
const YES = 'Yes, I am an automated assistant for Dellivery. Reply HELP to reach our team.';
const DAY_SLOT = 'Which day, and morning, afternoon or evening?';
const CONFIRM = 'Shall I book delivery for tomorrow, Thu 24 Dec, evening? Reply YES to confirm.';
const questions = (text: string) => (text.match(/\?/g) ?? []).length;
const writes = () => w.fake.requests.filter((r) => r.method === 'POST');

describe('the answer', () => {
  it.each([
    ['are you a bot?', 'en', /^Yes, I am an automated assistant for Dellivery\. Reply HELP/],
    ['kya aap robot ho', 'hi', /^Haan, main Dellivery ka automated assistant hoon\. .*HELP likhiye\. Kis din/],
    ['क्या आप बॉट हो', 'hi', /^हाँ, मैं Dellivery का ऑटोमेटेड सहायक हूँ। .*HELP लिखें। किस दिन/],
    ['நீங்கள் ரோபோவா', 'ta', /^ஆம், நான் Dellivery-யின் தானியங்கி உதவியாளர்\. .*HELP என்று அனுப்புங்கள்\. /],
  ])('%s: in the customer\'s language, with the open question once', async (text, language, reply) => {
    const c = await chat({ language });
    const [answer, ...more] = await c.say(text);
    expect(answer).toMatch(reply);
    expect(more).toEqual([]);
    expect(questions(answer!)).toBe(1);
    expect(await c.conv()).toMatchObject({ state: 'collecting', unclear_count: 0 });
    expect(writes()).toEqual([]);
  });

  it('all four texts are those of section 11.6, with no question of their own', () => {
    for (const lang of LANGS) {
      const text = render('reply.are_you_a_bot', lang, { open_question: '' });
      expect(text).toContain('HELP');
      expect(questions(text)).toBe(0);
    }
  });

  it('never counts as unclear: asked five times, the bot still answers and nobody is called', async () => {
    const c = await chat();
    await c.say('hmm the thing');
    const before = (await c.conv()).unclear_count;
    for (let i = 0; i < 5; i++) expect(await c.say('are you a bot?')).toEqual([`${YES} ${DAY_SLOT}`]);
    expect(await c.conv()).toMatchObject({ state: 'collecting', unclear_count: before, handoff_reason: null });
  });

  it('HELP after it reaches a person, as promised', async () => {
    const c = await chat();
    await c.say('are you a bot?');
    await c.say('HELP');
    expect(await c.conv()).toMatchObject({ state: 'needs_human', handoff_reason: 'customer_asked' });
  });
});

describe('the open question', () => {
  it('a confirmation stays open and is repeated; the next yes books it once', async () => {
    const c = await chat();
    expect(await c.say('tomorrow evening')).toEqual([CONFIRM]);
    expect(await c.say('is this a robot?')).toEqual([`${YES} ${CONFIRM}`]);
    expect((await c.conv()).state).toBe('confirming');
    await c.say('yes');
    expect(c.tms().next_attempt).toEqual({ date: '2026-12-24', slot: 'evening' });
    expect(w.fake.writesTo('reattempt')).toHaveLength(1);
  });

  it('a yes in the same message books nothing: the confirmation is asked again', async () => {
    for (const text of ['yes, are you a bot?', 'haan bot ho kya', 'are you a bot? yes tomorrow evening']) {
      const c = await chat();
      await c.say('tomorrow evening');
      const [answer] = await c.say(text);
      expect(questions(answer!)).toBe(1);
      expect((await c.conv()).state).toBe('confirming');
      expect(c.tms().status).toBe('NDR');
    }
    expect(writes()).toEqual([]);
  });

  it('the bot goes on waiting for the landmark, and the question is not saved as one', async () => {
    const c = await chat({ reason: 'ADDRESS_ISSUE', city: 'Mumbai' });
    const [ask] = await c.say('Flat 302, Shanti Apartments, Sector 21, 400021');
    expect(await c.say('are you a bot?')).toEqual([`${YES} ${ask}`]);
    expect((await c.conv()).pending_field).toBe('landmark');
    expect((await c.say('near SBI ATM'))[0]).toContain('Flat 302, Shanti Apartments, Sector 21, near SBI ATM, Mumbai 400021');
  });

  it('"stop the messages or the parcel?" is asked again, and MESSAGES still opts out', async () => {
    const c = await chat();
    const [ask] = await c.say('mat bhejo');
    expect((await c.say('are you a bot?'))[0]).toBe(`${YES} ${render('ask.stop_or_cancel', 'en')}`);
    expect(ask).toBeDefined();
    expect(await c.say('messages. are you a bot?')).toEqual([render('stop.done', 'en')]);
    expect((await c.conv()).state).toBe('opted_out');
  });

  it('after a booking there is no open question, so none is asked, and the booking stays', async () => {
    const c = await chat();
    await c.say('tomorrow evening');
    await c.say('yes');
    expect(await c.say('are you a bot?')).toEqual([YES]);
    expect(await c.conv()).toMatchObject({ state: 'resolved', outcome: 'reattempt' });
    expect(w.fake.writesTo('reattempt')).toHaveLength(1);
  });

  it('while the TMS has not answered: the answer, no question, and the change still goes on', async () => {
    const c = await chat();
    await c.say('tomorrow evening');
    w.fake.failBefore(50, 'reattempt');
    await c.say('yes');
    expect(await c.say('are you a bot?')).toEqual([YES]);
    expect((await c.conv()).state).toBe('write_pending');
  });
});

describe('a request in the same message', () => {
  it('complete: the answer, then the confirmation, in one message with one question', async () => {
    const c = await chat();
    expect(await c.say('are you a bot? send it tomorrow evening')).toEqual([`${YES} ${CONFIRM}`]);
    expect((await c.conv()).state).toBe('confirming');
    await c.say('yes');
    expect(c.tms().next_attempt).toEqual({ date: '2026-12-24', slot: 'evening' });
  });

  it('incomplete: the answer, then only what is missing', async () => {
    const c = await chat();
    const [answer, ...more] = await c.say('tomorrow. are you a robot?');
    expect(answer).toBe(`${YES} tomorrow, Thu 24 Dec works. Morning, afternoon or evening?`);
    expect(more).toEqual([]);
  });

  it.each([
    ['kal shaam ko bhej do, bot ho kya?', 'hi', 'confirming'],
    ['क्या आप बॉट हो? कल शाम को भेज दो', 'hi', 'confirming'],
    ['நீங்கள் ரோபோவா? நாளை மாலை அனுப்புங்கள்', 'ta', 'confirming'],
    ['are you a bot? I do not want it, cancel the order', 'en', 'confirming'],
    ['are you a bot? I will pay online', 'en', 'confirming'],
  ])('%s: one message, one question', async (text, language, state) => {
    const c = await chat({ language });
    const replies = await c.say(text);
    expect(replies).toHaveLength(1);
    expect(questions(replies[0]!)).toBe(1);
    expect(replies[0]).toContain('HELP');
    expect((await c.conv()).state).toBe(state);
    expect(writes()).toEqual([]);
  });

  it('a discount too: both answers, one question', async () => {
    const c = await chat();
    const [answer] = await c.say('are you a bot? give me a discount and send it tomorrow evening');
    expect(answer).toBe(`${YES} ${render('reply.money_short', 'en')} ${CONFIRM}`);
  });

  it('a wish for a person: the answer without the HELP hint, then the hand-off', async () => {
    const c = await chat();
    expect(await c.say('are you a bot? I want to talk to a person')).toEqual([`Yes, I am an automated assistant for Dellivery. ${render('handoff.customer', 'en')}`]);
    expect(await c.conv()).toMatchObject({ state: 'needs_human', handoff_reason: 'customer_asked' });
  });

  it('a STOP that may mean the parcel: the answer, then the one question about it', async () => {
    const c = await chat();
    expect(await c.say('are you a bot? mat bhejo')).toEqual([`${render('reply.are_you_a_bot', 'hinglish', { open_question: '' }).trim()} ${render('ask.stop_or_cancel', 'hinglish')}`]);
    const d = await chat();
    const [answer] = await d.say('are you a bot? stop these messages, but deliver tomorrow evening');
    expect(answer).toMatch(/^Yes, I am an automated assistant/);
    expect(questions(answer!)).toBe(1);
    expect((await d.conv()).state).toBe('confirming');
  });

  it('a robot in the parcel is not the question', async () => {
    const c = await chat();
    expect((await c.say('my robot vacuum did not come'))[0]).not.toContain('automated assistant');
    expect((await c.say('bottle toot gayi'))[0]).not.toMatch(/automated assistant/);
  });
});

describe('silence', () => {
  it('after a takeover a person answers, not the bot', async () => {
    const c = await chat();
    const id = await q.saveOpsUser(w.db, { email: 'a@x.test', name: 'Asha', passwordHash: 'x', role: 'agent', phoneAccess: true });
    await w.engine.takeOver(c.conversationId, { id, role: 'agent' });
    expect(await c.say('are you a bot?')).toEqual([]);
    expect(await c.say('are you a bot? send it tomorrow evening')).toEqual([]);
    expect(await c.proposal()).toBeUndefined();
  });

  it('after STOP nothing is sent, and a STOP beside the question gets only its one confirmation', async () => {
    const c = await chat();
    expect(await c.say('are you a bot? STOP')).toEqual([render('stop.done', 'en')]);
    expect(await c.say('are you a bot?')).toEqual([]);
    expect(c.tms().opted_out).toBe(true);
  });

  it('a chat handed to the team, or closed after abuse, stays as quiet as for any other message', async () => {
    const handed = await chat();
    await handed.say('I want to talk to a person');
    expect(await handed.say('are you a bot?')).toEqual([]);
    const closed = await chat();
    await closed.say('you are a bloody idiot');
    expect(await closed.say('are you a bot?')).toEqual([]);
    expect((await closed.conv()).state).toBe('closed');
  });
});
