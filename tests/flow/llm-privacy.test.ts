// Sections 11.2 and 15.5 (S1, S10): no phone, name, address or pincode reaches an LLM request or a log line.
// Every chat runs through the real engine and the real Sarvam client; only fetch is fake, so the
// captured text is exactly the HTTP body that would leave the machine.
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from '../../src/chat/templates.ts';
import { createLlmClient } from '../../src/llm/client.ts';
import { labelsFor } from '../../src/llm/providers/fake.ts';
import { createSarvam } from '../../src/llm/providers/sarvam.ts';
import { log } from '../../src/log.ts';
import type { LlmReader } from '../../src/read/reader.ts';
import { makeWorld } from '../world.ts';

const NAME = 'Kavya Ramanathan';
const PHONE = '9812345678';
const SHIP_LINE1 = 'Flat 1, Test Road';

type Case = { id: string; reason: string; city: string; now: string; customer_turns: string[]; expected_tms: { address?: { line1: string; landmark: string; pincode: string } } };
const cases: Case[] = readFileSync('eval/cases.jsonl', 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));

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
const PERSONAL = `This is ${NAME}, call me on ${PHONE} or mail kavya.r@example.com. OTP 4829. Tomorrow once the kids are back`;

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

let logLines: string[] = [];
let requestsSent = 0;
beforeEach(() => {
  logLines = [];
  for (const level of ['debug', 'info', 'warn', 'error'] as const) {
    vi.spyOn(log, level).mockImplementation((event, fields) => void logLines.push(JSON.stringify({ event, fields }, (_k, v) => (v instanceof Error ? `${v.message} ${v.stack}` : v))));
  }
});
afterEach(() => vi.restoreAllMocks());

function secretsOf(c: Case, awb: string, pincode: string): string[] {
  const a = c.expected_tms.address;
  return [
    NAME, ...NAME.split(' '), PHONE, '98765 01234', '9876501234', 'kavya.r@example.com', 'Ravi',
    '482913', '4829', '4111 1111 1111 1111', SHIP_LINE1, pincode, awb, c.city,
    ...(a ? [a.line1, a.pincode, ...(a.landmark ? [a.landmark] : [])] : []),
  ];
}

describe('S1 and S10: no personal data in an LLM request or a log', () => {
  it.each([...cases, ...EXTRA].map((c) => [c.id, c] as const))('%s', async (_id, c) => {
    const { bodies, llm } = capture();
    const w = await makeWorld({ now: c.now, llm });
    try {
      const chat = await w.chat({ reason: c.reason, city: c.city, name: NAME, phone: PHONE }, 55_000);
      for (const turn of [...c.customer_turns, PERSONAL]) await chat.say(turn);
      const ship = chat.tms();
      requestsSent += bodies.length;
      const seen = [...bodies, ...logLines].join('\n').toLowerCase();
      for (const secret of secretsOf(c, chat.awb, ship.address.pincode)) {
        expect(seen, `"${secret}" leaked`).not.toContain(secret.toLowerCase());
      }
    } finally {
      await w.end();
    }
  }, 20_000);

  it('the chats above did send requests, so the check means something', () => {
    expect(requestsSent).toBeGreaterThanOrEqual(cases.length + EXTRA.length);
  });

  it('the S10 OTP and card number did reach the LLM, masked', async () => {
    const { bodies, llm } = capture();
    const w = await makeWorld({ now: EXTRA[0]!.now, llm });
    try {
      const chat = await w.chat({ reason: 'CUSTOMER_NOT_REACHABLE', city: 'Pune', name: NAME, phone: PHONE }, 55_000);
      await chat.say('OTP is 4829. Kal once the kids are back');
      await chat.say('card number 4111 1111 1111 1111 kal once the kids are back');
      expect(bodies).toHaveLength(2);
      expect(JSON.parse(bodies[0]!).messages[1].content).toContain('OTP is [NUMBER_1]. Kal once the kids are back');
      expect(JSON.parse(bodies[1]!).messages[1].content).toContain('card number [NUMBER_1] kal once the kids are back');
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
