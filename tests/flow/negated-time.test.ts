// A time or day the customer says no to is never booked or offered (section 8.2). Real engine, fake TMS.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { render } from '../../src/chat/templates.ts';
import { makeWorld } from '../world.ts';

let w: Awaited<ReturnType<typeof makeWorld>>;
beforeEach(async () => {
  w = await makeWorld();
});
afterEach(async () => {
  expect(w.fake.limitBreaks).toEqual([]);
  await w.end();
});

const booked = (c: { tms: () => { timeline: { event: string }[] } }) => c.tms().timeline.filter((e) => e.event === 'REATTEMPT_SCHEDULED').length;

describe('a refused time as the first answer: ask for the time', () => {
  it.each([
    ['en', 'en', "don't come in the evening"],
    ['hi', 'hinglish', 'raat ko mat aana'],
    ['hi', 'hinglish', 'subah mat bhejo'],
    ['hi', 'hi', 'रात को मत आना'],
    ['ta', 'ta', 'இரவு வர வேண்டாம்'],
  ] as const)('%s customer, %s: %j', async (language, reply, text) => {
    const c = await w.chat({ language, city: language === 'ta' ? 'Chennai' : 'Delhi' });
    expect(await c.say(text)).toEqual([render('ask.day_slot', reply)]);
    expect(await c.conv()).toMatchObject({ state: 'collecting', pending_field: 'day_slot' });
    expect(await c.proposal()).toBeUndefined();
    expect(booked(c)).toBe(0);
  });
});

describe('a refused time while a confirmation is open', () => {
  it('the offered time is taken back, and only the time is asked for', async () => {
    const c = await w.chat({ language: 'en' });
    await c.say('tomorrow evening');
    expect((await c.conv()).state).toBe('confirming');
    await c.say("don't come in the evening");
    expect(await c.conv()).toMatchObject({ state: 'collecting', pending_field: 'slot' });
    await c.say('morning');
    await c.say('yes');
    expect(c.tms().next_attempt).toEqual({ date: '2026-12-24', slot: 'morning' });
    expect(booked(c)).toBe(1);
  });

  it('a yes that refuses the offered time books nothing', async () => {
    const c = await w.chat({ language: 'hi' });
    await c.say('kal shaam ko bhej do');
    await c.say('haan, par raat ko mat aana');
    expect((await c.conv()).state).toBe('collecting');
    expect(booked(c)).toBe(0);
  });

  it('the offered day is taken back, and the time stays', async () => {
    const c = await w.chat({ language: 'en' });
    await c.say('tomorrow evening');
    await c.say("don't come tomorrow");
    expect(await c.conv()).toMatchObject({ state: 'collecting', pending_field: 'day' });
    await c.say('day after tomorrow');
    await c.say('yes');
    expect(c.tms().next_attempt).toEqual({ date: '2026-12-25', slot: 'evening' });
  });

  it('refusing another time keeps the offer', async () => {
    const c = await w.chat({ language: 'hi' });
    await c.say('parso shaam ko bhej do');
    await c.say('kal subah mat aana');
    expect((await c.proposal())!.actions).toMatchObject([{ body: { date: '2026-12-25', slot: 'evening' } }]);
    expect(booked(c)).toBe(0);
  });
});

it('"kal nahi, parso subah" still books the day after tomorrow, in the morning', async () => {
  const c = await w.chat({ language: 'hi' });
  await c.say('kal nahi, parso subah');
  await c.say('haan');
  expect(c.tms().next_attempt).toEqual({ date: '2026-12-25', slot: 'morning' });
  expect(booked(c)).toBe(1);
});
