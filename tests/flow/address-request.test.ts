// Sections 7.4 and 8.5: an address and a request in one message, up to what the TMS holds; and the check
// just before an address is proposed: a word that may be a request or a name is asked for, never guessed.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { makeWorld } from '../world.ts';

let w: Awaited<ReturnType<typeof makeWorld>>;
beforeEach(async () => {
  w = await makeWorld();
});
afterEach(async () => {
  expect(w.fake.limitBreaks).toEqual([]);
  await w.end();
});
const open = (city = 'Bengaluru', language = 'en') => w.chat({ reason: 'ADDRESS_ISSUE', city, language });
const ADDRESS = { line1: 'Door 12, 2nd Main Road', landmark: 'Metro station', pincode: '560038' };

describe('one message, one "yes": the address and the booking', () => {
  it.each([
    ['Door 12, 2nd Main Road, near Metro station, 560038. Come today evening', 'Bengaluru', 'yes', ADDRESS, '2026-12-23', 'evening'],
    ['Come today evening Door 12, 2nd Main Road, near Metro station, 560038', 'Bengaluru', 'yes', ADDRESS, '2026-12-23', 'evening'],
    ['560038, Door 12, 2nd Main Road, near Metro station\ntomorrow morning please, call before coming', 'Bengaluru', 'yes', ADDRESS, '2026-12-24', 'morning'],
    ['Flat 5, Sagar Society, Barista ke paas, 110016 kal shaam ko bhej do', 'Delhi', 'haan', { line1: 'Flat 5, Sagar Society', landmark: 'Barista', pincode: '110016' }, '2026-12-24', 'evening'],
    ['मकान 14, राजेंद्र नगर, शिव मंदिर के पास, 800016। आज शाम को भेजो', 'Patna', 'हाँ', { line1: 'मकान 14, राजेंद्र नगर', landmark: 'शिव मंदिर', pincode: '800016' }, '2026-12-23', 'evening'],
    ['நாளை மாலை வாருங்கள், கதவு எண் 14, காமராஜ் நகர், முருகன் கோவில் அருகில், 641012', 'Coimbatore', 'ஆம்', { line1: 'கதவு எண் 14, காமராஜ் நகர்', landmark: 'முருகன் கோவில்', pincode: '641012' }, '2026-12-24', 'evening'],
  ])('%s', async (text, city, yes, address, date, slot) => {
    const c = await open(city);
    await c.say(text);
    expect((await c.proposal())!.actions.map((a) => a.kind)).toEqual(['address', 'reattempt']);
    await c.say(yes);
    expect(c.tms().address).toMatchObject(address);
    expect(c.tms().next_attempt).toEqual({ date, slot });
  });
});

describe('a word that may be a request or a name', () => {
  it('is asked for once; the answer without it is saved', async () => {
    const c = await open();
    const [ask] = await c.say('evening Rose Villa, MG Road, near SBI ATM, 560038');
    expect(ask).toBe('Thanks. I still need your house or flat number and area.');
    expect(await c.proposal()).toBeUndefined();
    expect((await c.conv()).pending_field).toBe('line1');
    await c.say('Rose Villa, MG Road');
    await c.say('yes');
    expect(c.tms().address).toMatchObject({ line1: 'Rose Villa, MG Road', landmark: 'SBI ATM', pincode: '560038' });
    expect(c.tms().next_attempt).toBeNull();
  });

  it('the customer writes it again: it is part of the name, and is not asked for a third time', async () => {
    const c = await open();
    await c.say('Flat 3, MG Road, near Night Queen Hotel, 560038');
    expect((await c.conv()).pending_field).toBe('landmark');
    const [confirm] = await c.say('Night Queen Hotel');
    expect(confirm).toContain('near Night Queen Hotel');
    await c.say('yes');
    expect(c.tms().address).toMatchObject({ line1: 'Flat 3, MG Road', landmark: 'Night Queen Hotel' });
    // Later only the pincode changes: the name the customer already confirmed is not asked for again.
    expect((await c.say('sorry, the pincode is 560034'))[0]).toContain('near Night Queen Hotel, Bengaluru 560034');
  });

  it('"today evening Rose Villa": the request is kept, the address part is asked for, and both are booked', async () => {
    const c = await open();
    await c.say('today evening Rose Villa, MG Road, near SBI ATM, 560038');
    expect(await c.proposal()).toBeUndefined();
    await c.say('Rose Villa, MG Road');
    await c.say('yes');
    expect(c.tms().address).toMatchObject({ line1: 'Rose Villa, MG Road' });
    expect(c.tms().next_attempt).toEqual({ date: '2026-12-23', slot: 'evening' });
  });
});

describe('a word nobody can place', () => {
  it('a name that looks like a request is never cut: asked for once, then saved whole', async () => {
    const c = await open('Jaipur');
    await c.say('Flat 5, Soni Colony, Aana Sagar lake ke paas, 302001');
    expect(await c.proposal()).toBeUndefined();
    expect((await c.conv()).pending_field).toBe('landmark');
    await c.say('Aana Sagar lake ke paas');
    await c.say('haan');
    expect(c.tms().address).toMatchObject({ line1: 'Flat 5, Soni Colony', landmark: 'Aana Sagar lake', pincode: '302001' });
  });

  it('"Koramangala come today evening": the area is asked for once, and then both are booked', async () => {
    const c = await open();
    const [ask] = await c.say('Flat 3, 5th Block, Koramangala come today evening, near Forum Mall, 560034');
    expect(ask).toBe('Thanks. I still need your house or flat number and area.');
    await c.say('Flat 3, 5th Block, Koramangala');
    await c.say('yes');
    expect(c.tms().address).toMatchObject({ line1: 'Flat 3, 5th Block, Koramangala', landmark: 'Forum Mall', pincode: '560034' });
    expect(c.tms().next_attempt).toEqual({ date: '2026-12-23', slot: 'evening' });
  });
});

describe('the check just before the address is proposed', () => {
  it.each([['line1', 'Door 12, 2nd Main Road, Come'], ['line1', 'Door 12, 2nd Main Road, please'], ['landmark', 'Metro station jaldi bhejo'], ['landmark', 'शिव मंदिर आज शाम']])(
    '%s "%s" in the draft, however it got there, is never proposed', async (part, text) => {
      const c = await open();
      await w.db`update conversations set draft = ${JSON.stringify({ goals: ['address'], ...ADDRESS, pincode: undefined, [part]: text })}::text::jsonb where id = ${c.conversationId}`;
      await c.say('560038');
      expect(await c.proposal()).toBeUndefined();
      expect((await c.conv()).pending_field).toBe(part);
    },
  );
});
