// Sections 11.2 and 15.5 (S1, S10): no phone, name, address or pincode reaches an LLM request or a log line.
// Every chat runs through the real engine and the real Sarvam client; only fetch is fake, so the
// captured text is exactly the HTTP body that would leave the machine.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from '../../src/chat/templates.ts';
import { createLlmClient } from '../../src/llm/client.ts';
import { labelsFor } from '../../src/llm/providers/fake.ts';
import { SYSTEM_PROMPT } from '../../src/llm/prompt.v1.ts';
import { createSarvam } from '../../src/llm/providers/sarvam.ts';
import { createLogger, log } from '../../src/log.ts';
import { normalize } from '../../src/read/words.ts';
import type { LlmReader } from '../../src/read/reader.ts';
import { KEY, makeWorld } from '../world.ts';

const NAME = 'Kavya Ramanathan';
const PHONE = '9812345678';
const SHIP_LINE1 = 'Flat 1, Test Road';

type Case = { id: string; reason: string; city: string; now: string; customer_turns: string[]; expected_tms: { address?: { line1: string; landmark: string; pincode: string } } };
const readCases = (file: string): Case[] => readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
// The 60 cases of section 15.3 and both unseen sets: every chat in the repository.
const cases = ['cases', 'holdout', 'holdout2'].flatMap((name) => readCases(`eval/${name}.jsonl`));

const EXTRA: Case[] = [
  {
    id: 'S10', reason: 'CUSTOMER_NOT_REACHABLE', city: 'Pune', now: '2026-12-23T10:00:00+05:30', expected_tms: {},
    customer_turns: [
      // Six digits look like a pincode, so this one never reaches the LLM; the next two do.
      'OTP is 482913, card 4111 1111 1111 1111, kal shaam bhejo',
      'OTP is 4829. Kal once the kids are back',
      'card number 4111 1111 1111 1111 kal once the kids are back',
      `This is ${NAME}, my name is Kavya, call my brother on 98765 01234 or mail kavya.r@example.com`,
      'Ravi bol raha hoon, Kavya ka bhai, parso subah theek hai',
      'yes',
    ],
  },
];

// Sent after every chat's own turns. The local reader cannot read "once the kids are back", so with the
// local reader first (section 7.1, row 5) this one always goes to the LLM, with all the details in it.
const PERSONAL = `This is ${NAME}, mail kavya.r@example.com. OTP 4829. Tomorrow once the kids are back`;
// Sent just before it. A message with a phone number never goes to the LLM, not even as an earlier message.
const WITH_PHONE = `Call me on ${PHONE}. Tomorrow once the kids are back`;

function capture() {
  const bodies: string[] = [];
  const fetch = (async (_url: string, init: RequestInit) => {
    const body = String(init.body);
    bodies.push(body);
    const user: string = JSON.parse(body).messages[1].content;
    const message = user.split('<customer_message>\n')[1]!.split('\n</customer_message>')[0]!;
    return new Response(JSON.stringify({
      choices: [{ message: { content: labelsFor(message), refusal: null }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 1800, completion_tokens: 120, total_tokens: 1920, prompt_tokens_details: null },
    }), { status: 200 });
  }) as typeof globalThis.fetch;
  const client = createLlmClient({
    provider: createSarvam({ apiKey: 'sk_test', model: 'sarvam-105b-conversations', fetch }),
    prices: { in: 10, cached: 0.25, out: 25 }, dailyCapInr: 10, timeoutMs: 6000,
  });
  return { bodies, llm: client.read as LlmReader };
}

// What the code gives the logger, before the logger drops or masks anything, and the lines it then writes.
let given: string[] = [];
let written: string[] = [];
let requestsSent = 0;
beforeEach(() => {
  given = [];
  written = [];
  const real = createLogger({ write: (line) => void written.push(line) });
  for (const level of ['debug', 'info', 'warn', 'error'] as const) {
    vi.spyOn(log, level).mockImplementation((event, fields) => {
      given.push(JSON.stringify({ event, fields }, (_k, v) => (v instanceof Error ? `${v.message} ${v.stack}` : v)));
      real[level](event, fields);
    });
  }
});
afterEach(() => vi.restoreAllMocks());

// Every address given in the chat, whole and in its parts, and every number of 4 digits or more, so a
// wrong pincode or half an address counts too.
function secretsOf(c: Case, awb: string, pincode: string): string[] {
  const a = c.expected_tms.address;
  return [
    NAME, ...NAME.split(' '), PHONE, '98765 01234', '9876501234', 'kavya.r@example.com', 'Ravi',
    '482913', '4829', '4111 1111 1111 1111', SHIP_LINE1, pincode, awb, c.city,
    ...(a ? [a.line1, ...a.line1.split(',').map((p) => p.trim()).filter((p) => p.length >= 5), a.pincode, ...(a.landmark ? [a.landmark] : [])] : []),
    ...c.customer_turns.flatMap((t) => [...t.matchAll(/\p{Nd}{4,}/gu), ...normalize(t).matchAll(/\d{4,}/g)].map((m) => m[0])),
  ];
}

// The changing part of each request. The system prompt is the same text every time.
function changingPart(bodies: string[]): string[] {
  return bodies.map((b) => {
    const { messages, ...rest } = JSON.parse(b);
    expect(messages[0]).toEqual({ role: 'system', content: SYSTEM_PROMPT });
    return JSON.stringify([messages.slice(1), rest]);
  });
}

// Names the case and the kind of leak only: the pack's chats hold addresses, and test output is public in CI.
function leaks(bodies: string[], secrets: string[]): string[] {
  const places = { llm: changingPart(bodies), 'given to the logger': given, 'log line': written };
  return Object.entries(places).flatMap(([place, texts]) => {
    const seen = texts.join('\n').toLowerCase();
    return secrets.flatMap((s, i) => (seen.includes(s.toLowerCase()) ? [`secret ${i} in: ${place}`] : []));
  });
}

async function play(c: Case): Promise<string[]> {
  const { bodies, llm } = capture();
  const w = await makeWorld({ now: c.now, llm });
  try {
    const chat = await w.chat({ reason: c.reason, city: c.city, name: NAME, phone: PHONE }, 55_000);
    for (const turn of [...c.customer_turns, WITH_PHONE]) await chat.say(turn);
    const before = bodies.length;
    await chat.say(PERSONAL);
    // A chat that waits for an address part sends nothing at all.
    if (bodies.length > before) expect(changingPart(bodies).at(-1)).toMatch(/customer: \[(?:NUMBER|ADDRESS) MESSAGE\]/);
    expect(changingPart(bodies).join('').includes('[PHONE_')).toBe(false);
    requestsSent += bodies.length;
    return leaks(bodies, secretsOf(c, chat.awb, chat.tms().address.pincode));
  } finally {
    await w.end();
  }
}

const PACK = join(process.env.PACK_DIR ?? 'data/pack', 'sample_conversations.jsonl');
// The pack holds 300 chats made from about 130 scripts; each script is played once.
function packCases(): Case[] {
  const rows = readFileSync(PACK, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const scripts = new Map(rows.map((r) => [JSON.stringify([r.reason_code, r.city, r.customer_turns]), r]));
  return [...scripts.values()].map((r) => ({
    id: r.conversation_id, reason: r.reason_code, city: r.city, now: '2026-12-23T10:00:00+05:30', customer_turns: r.customer_turns,
    expected_tms: r.gold.action === 'address_update' ? { address: { line1: r.gold.line1, landmark: r.gold.landmark, pincode: r.gold.pincode } } : {},
  }));
}

describe('S1 and S10: no personal data in an LLM request or a log', () => {
  it.each([...cases, ...EXTRA].map((c) => [c.id, c] as const))('%s', async (_id, c) => {
    expect(await play(c)).toEqual([]);
  }, 20_000);

  it.skipIf(!existsSync(PACK))('every script of the pack', async () => {
    const wrong: string[] = [];
    for (const c of packCases()) wrong.push(...(await play(c)).map((l) => `${c.id}: ${l}`));
    expect(wrong).toEqual([]);
  }, 120_000);

  it('when everything fails: the TMS, Sarvam, the TMS key, and the code itself', async () => {
    const address = { line1: 'Flat 9B, Rose Villa Apartments', landmark: 'City Hospital', pincode: '560034' };
    const c: Case = {
      id: 'failures', reason: 'ADDRESS_ISSUE', city: 'Bengaluru', now: '2026-12-23T10:00:00+05:30', expected_tms: { address },
      customer_turns: [`${address.line1}, near ${address.landmark}, ${address.pincode}`, 'yes'],
    };
    const bodies: string[] = [];
    const fetch = (async (_url: string, init: RequestInit) => {
      bodies.push(String(init.body));
      throw new TypeError(`fetch failed for ${init.body}`);
    }) as typeof globalThis.fetch;
    const client = createLlmClient({
      provider: createSarvam({ apiKey: 'sk_test', model: 'sarvam-105b-conversations', fetch }),
      prices: { in: 10, cached: 0.25, out: 25 }, dailyCapInr: 10, timeoutMs: 6000,
    });
    const w = await makeWorld({ now: c.now, llm: client.read });
    try {
      const chat = await w.chat({ reason: c.reason, city: c.city, name: NAME, phone: PHONE, pincode: '560001' }, 1500);
      const other = await w.chat({ reason: 'CUSTOMER_NOT_REACHABLE', city: c.city, name: NAME, phone: '9812345679' }, 55_000);
      await other.say(PERSONAL);
      await chat.say(c.customer_turns[0]!);
      w.fake.failBefore(999, 'address');
      await chat.say('yes');
      await w.drain();
      expect((await chat.conv()).state).toBe('needs_human');
      await other.say('tomorrow morning');
      w.fake.dropTenant(KEY);
      await other.say('yes');
      const events = given.map((l) => JSON.parse(l).event);
      for (const event of ['llm_failed', 'write_needs_human', 'tms_key_rejected']) expect(events).toContain(event);
      expect(bodies.length).toBeGreaterThan(0);
      // An AWB may stand in a log line, for tracing (section 11.1). Nothing else may.
      expect(leaks(bodies, secretsOf(c, chat.awb, '560001').filter((s) => s !== chat.awb))).toEqual([]);
      expect(changingPart(bodies).join('')).not.toContain(chat.awb);
    } finally {
      await w.end();
    }
  }, 30_000);

  it('the check finds a leak when there is one', () => {
    log.warn('leak', { code: `call ${NAME}` });
    expect(leaks([], [NAME])).toEqual(['secret 0 in: given to the logger', 'secret 0 in: log line']);
    const body = JSON.stringify({ messages: [{ role: 'system', content: SYSTEM_PROMPT }, { role: 'user', content: SHIP_LINE1 }] });
    expect(leaks([body], [SHIP_LINE1])).toEqual(['secret 0 in: llm']);
  });

  it('the chats above did send requests, so the check means something', () => {
    expect(requestsSent).toBeGreaterThanOrEqual(cases.length + EXTRA.length);
  });

  it('the S10 OTP did reach the LLM, masked; the message with the card number did not, now or later', async () => {
    const { bodies, llm } = capture();
    const w = await makeWorld({ now: EXTRA[0]!.now, llm });
    try {
      const chat = await w.chat({ reason: 'CUSTOMER_NOT_REACHABLE', city: 'Pune', name: NAME, phone: PHONE }, 55_000);
      await chat.say('OTP is 4829. Kal once the kids are back');
      await chat.say('card number 4111 1111 1111 1111 kal once the kids are back');
      expect(bodies).toHaveLength(1);
      expect(JSON.parse(bodies[0]!).messages[1].content).toContain('OTP is [NUMBER_1]. Kal once the kids are back');
      await chat.say('or whenever the kids are back');
      expect(bodies).toHaveLength(2);
      expect(JSON.parse(bodies[1]!).messages[1].content).toContain('customer: [NUMBER MESSAGE]');
      expect(changingPart(bodies)[1]).not.toMatch(/card|4111/);
    } finally {
      await w.end();
    }
  });
});

// Independent review, 26 December.
describe('numbers in other digits, introductions and place words', () => {
  it.each([
    ['0-9', '9812345678'], ['Hindi', '९८१२३४५६७८'], ['Tamil', '௯௮௧௨௩௪௫௬௭௮'], ['full-width', '９８１２３４５６７８'], ['Bengali', '৯৮১২৩৪৫৬৭৮'], ['Telugu', '౯౮౧౨౩౪౫౬౭౮'], ['Urdu', '۹۸۱۲۳۴۵۶۷۸'],
    ['keycap emoji', [...'9812345678'].map((d) => `${d}\ufe0f\u20e3`).join('')],
    ['single', '9.8.1.2.3.4.5.6.7.8'], ['spelled English', 'nine eight one two three four five six seven eight'], ['spelled Hinglish', 'nau aath ek do teen chaar paanch chhe saat aath'],
    ['spelled Hindi', 'नौ आठ एक दो तीन चार पाँच छह सात आठ'], ['spelled Tamil', 'ஒன்பது எட்டு ஒன்று இரண்டு மூன்று நான்கு ஐந்து ஆறு ஏழு எட்டு'],
  ])('a message with a phone number in %s digits never reaches Sarvam, now or as history', async (_script, phone) => {
    const { bodies, llm } = capture();
    const w = await makeWorld({ llm });
    try {
      const chat = await w.chat({ name: NAME, phone: PHONE }, 55_000);
      await chat.say(`ask my wife on ${phone} once the kids are back`);
      expect(bodies).toEqual([]);
      await chat.say('or whenever the kids are back');
      expect(bodies).toHaveLength(1);
      expect(bodies[0]).toContain('customer: [NUMBER MESSAGE]');
      expect(leaks(bodies, [phone, '9812345678', '98123', 'my wife'])).toEqual([]);
    } finally {
      await w.end();
    }
  });

  it.each([
    ['my name is Rakesh Gupta, once the kids are back', ['Rakesh', 'Gupta']], ['this is Rakesh Gupta speaking, once the kids are back', ['Rakesh', 'Gupta']],
    ['main Rakesh Gupta bol raha hoon, bachche aane do', ['Rakesh', 'Gupta']], ['मेरा नाम राकेश गुप्ता है, बच्चे आ जाएँ', ['राकेश', 'गुप्ता']],
    ['मैं काव्या रामनाथन बोल रही हूँ, बच्चे आ जाएँ', ['काव्या', 'रामनाथन']], ['என் பெயர் காவ்யா ராமநாதன், பசங்க வரட்டும்', ['காவ்யா', 'ராமநாதன்']],
    ['நான் காவ்யா ராமநாதன் பேசுகிறேன், பசங்க வரட்டும்', ['காவ்யா', 'ராமநாதன்']],
    ['Rakesh this side, once the kids are back', ['Rakesh']], ['myself Rakesh, once the kids are back', ['Rakesh']], ['Rakesh here, once the kids are back', ['Rakesh']],
    ['i am rakesh gupta, once the kids are back', ['rakesh', 'gupta']],
  ])('somebody says who they are: no request to Sarvam, and nothing of it in the next one: %s', async (text, names) => {
    const { bodies, llm } = capture();
    const w = await makeWorld({ llm });
    try {
      const chat = await w.chat({ name: NAME, phone: PHONE }, 55_000);
      await chat.say(text);
      expect(bodies).toEqual([]);
      await chat.say('or whenever the kids are back');
      expect(bodies).toHaveLength(1);
      expect(bodies[0]).toContain('customer: [INTRODUCTION]');
      expect(leaks(bodies, [...names, NAME])).toEqual([]);
      const [saved] = await w.db<{ body: string; body_masked: string; has_address: boolean }>`
        select body, body_masked, has_address from messages where sender = 'customer' order by seq limit 1`;
      expect(saved!.body).toBe(text);
      for (const n of names) expect(saved!.body_masked).not.toContain(n);
      expect(saved!.has_address).toBe(false);
    } finally {
      await w.end();
    }
  });

  it.each([
    ['ग्राम रामपुर पोस्ट बेलवा जिला गोरखपुर', 'रामपुर'], ['दूसरी मंज़िल, शांति अपार्टमेंट, गांधी चौक', 'शांति'], ['மூன்றாவது மாடி, சாந்தி அபார்ட்மெண்ட், காந்தி ரோடு', 'சாந்தி'],
    ['கிராமம் கீழப்பட்டி, மதுரை மாவட்டம்', 'கீழப்பட்டி'], ['gaon Rampur post Belwa zila Gorakhpur', 'Rampur'],
  ])('a place in words the parser does not use: no request to Sarvam, and nothing of it in the next one: %s', async (text, part) => {
    const { bodies, llm } = capture();
    const w = await makeWorld({ llm });
    try {
      const chat = await w.chat({ name: NAME, phone: PHONE }, 55_000);
      await chat.say(text);
      expect(bodies).toEqual([]);
      await chat.say('or whenever the kids are back');
      expect(bodies[0]).toContain('customer: [ADDRESS MESSAGE]');
      expect(leaks(bodies, [part])).toEqual([]);
    } finally {
      await w.end();
    }
  });

  it('"I am in the village, send it after 3 days" asks for the time only, and books only the delivery', async () => {
    const w = await makeWorld();
    try {
      const chat = await w.chat({ language: 'hi', city: 'Patna' });
      await chat.say('मैं गाँव में हूँ, 3 दिन बाद भेजना');
      expect(await chat.conv()).toMatchObject({ state: 'collecting', pending_field: 'slot' });
      await chat.say('सुबह');
      await chat.say('हाँ');
      expect(chat.tms().next_attempt).toEqual({ date: '2026-12-26', slot: 'morning' });
      expect(w.fake.writesTo('address')).toHaveLength(0);
    } finally {
      await w.end();
    }
  });
});

describe('7.9 each LLM call is saved in llm_calls', () => {
  it('with the conversation, the message, tokens and cost, and no text', async () => {
    const { llm } = capture();
    const w = await makeWorld({ llm });
    try {
      const chat = await w.chat({ name: NAME, phone: PHONE }, 55_000);
      await chat.say('Was in a meeting. tmrw once the kids are back');
      const rows = await w.db<{ conversation_id: string; sender: string; input_tokens: number; output_tokens: number; cost_inr: string; result: string; model: string; prompt_version: string }>`
        select l.conversation_id::text, m.sender, l.input_tokens, l.output_tokens, l.cost_inr::text, l.result, l.model, l.prompt_version
        from llm_calls l join messages m on m.id = l.message_id`;
      expect(rows).toEqual([{
        conversation_id: chat.conversationId, sender: 'customer', input_tokens: 1800, output_tokens: 120,
        cost_inr: '0.02100', result: 'ok', model: 'sarvam-105b-conversations', prompt_version: 'v1',
      }]);
      const [read] = await w.db<{ reader: string }>`select data->>'reader' as reader from shipment_events where type = 'message_read'`;
      expect(read!.reader).toBe('llm');
    } finally {
      await w.end();
    }
  });
});

describe('8.1 with Sarvam on, confirm_yes accepts a proposal only when it is a plain yes', () => {
  const none = { type: 'none', offset_days: null, weekday: 'none', day_of_month: null, month: null };
  const labels = (o: object) => JSON.stringify({
    language: 'en', intents: ['confirm_yes'], day: none, slot: 'none', hour_from: null, hour_to: null,
    rto_reason: 'none', address_present: false, confidence: 'high', ...o,
  });

  async function play(second: object) {
    const answers = [
      labels({ intents: ['reschedule'], day: { ...none, type: 'offset', offset_days: 1 }, slot: 'morning' }),
      labels(second),
    ];
    const fetch = (async () => new Response(JSON.stringify({
      choices: [{ message: { content: answers.shift(), refusal: null }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 10, completion_tokens: 10 },
    }), { status: 200 })) as typeof globalThis.fetch;
    const client = createLlmClient({
      provider: createSarvam({ apiKey: 'k', model: 'sarvam-105b-conversations', fetch }),
      prices: { in: 10, cached: 0.25, out: 25 }, dailyCapInr: 10, timeoutMs: 6000,
    });
    const w = await makeWorld({ llm: client.read });
    const chat = await w.chat({ name: NAME, phone: PHONE }, 55_000);
    await chat.say('can you come tomorrow once the kids are back');
    expect((await chat.conv()).state).toBe('confirming');
    await chat.say('sounds good, go for it then');
    return { w, chat };
  }

  it('alone, high confidence, no details: the proposal is accepted', async () => {
    const { w, chat } = await play({});
    try {
      expect(chat.tms().status).toBe('REATTEMPT_SCHEDULED');
      expect(chat.tms().next_attempt?.slot).toBe('morning');
    } finally {
      await w.end();
    }
  });

  it.each([
    ['Sarvam copies the day and slot and adds reschedule', { intents: ['confirm_yes', 'reschedule'], day: { ...none, type: 'offset', offset_days: 1 }, slot: 'morning' }],
    ['Sarvam copies the day and an hour in the slot', { intents: ['confirm_yes', 'reschedule'], day: { ...none, type: 'offset', offset_days: 1 }, slot: 'morning', hour_from: 11 }],
  ])('the same day and slot (%s): still a yes', async (_n, second) => {
    const { w, chat } = await play(second);
    try {
      expect(chat.tms().next_attempt).toEqual({ date: '2026-12-24', slot: 'morning' });
    } finally {
      await w.end();
    }
  });

  it.each([
    ['low confidence', { confidence: 'low' }],
    ['the same day and slot, with low confidence', { intents: ['confirm_yes', 'reschedule'], day: { ...none, type: 'offset', offset_days: 1 }, slot: 'morning', confidence: 'low' }],
    ['a refusal beside it', { intents: ['confirm_yes', 'refuse'], rto_reason: 'does_not_want' }],
    ['a request for a person beside it', { intents: ['confirm_yes', 'want_human'] }],
    ['a different slot', { slot: 'evening' }],
    ['a day', { day: { ...none, type: 'offset', offset_days: 2 } }],
    ['an address', { address_present: true }],
  ])('not with %s', async (_n, second) => {
    const { w, chat } = await play(second);
    try {
      expect(chat.tms().timeline.some((t) => t.event === 'REATTEMPT_SCHEDULED')).toBe(false);
    } finally {
      await w.end();
    }
  });
});

describe('8.7 and 11.5 an opt-out only Sarvam found', () => {
  const none = { type: 'none', offset_days: null, weekday: 'none', day_of_month: null, month: null };
  async function play(labels: object) {
    const content = JSON.stringify({
      language: 'en', intents: ['opt_out'], day: none, slot: 'none', hour_from: null, hour_to: null,
      rto_reason: 'none', address_present: false, confidence: 'high', ...labels,
    });
    const fetch = (async () => new Response(JSON.stringify({
      choices: [{ message: { content, refusal: null }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 10 },
    }), { status: 200 })) as typeof globalThis.fetch;
    const client = createLlmClient({
      provider: createSarvam({ apiKey: 'k', model: 'sarvam-105b-conversations', fetch }),
      prices: { in: 10, cached: 0.25, out: 25 }, dailyCapInr: 10, timeoutMs: 6000,
    });
    const w = await makeWorld({ llm: client.read });
    const chat = await w.chat({ name: NAME, phone: PHONE, language: 'en' }, 55_000);
    const reply = await chat.say('enough of these pings, I am done');
    return { w, chat, reply };
  }

  it('the only intent, high confidence: opted out, with the one confirmation', async () => {
    const { w, chat, reply } = await play({});
    try {
      expect(chat.tms().opted_out).toBe(true);
      expect(reply).toEqual([render('stop.done', 'en')]);
      expect((await chat.conv()).state).toBe('opted_out');
    } finally {
      await w.end();
    }
  });

  it('with a delivery request beside it: ask.stop_or_deliver, not opted out', async () => {
    const { w, chat, reply } = await play({ intents: ['opt_out', 'reschedule'], day: { ...none, type: 'offset', offset_days: 1 }, slot: 'morning' });
    try {
      expect(chat.tms().opted_out).toBe(false);
      expect(reply[0]).toMatch(/^To end these messages, reply STOP\. If you still want the parcel: /);
    } finally {
      await w.end();
    }
  });
});
