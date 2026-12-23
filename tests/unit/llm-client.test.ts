// Sections 7.7 to 7.9: the Sarvam request, timeouts, fallback, pauses, daily cap, cost record, answer cache.
import { afterEach, describe, expect, it } from 'vitest';
import { fixClock, now, useRealClock } from '../../src/clock.ts';
import { createLlmClient, memoryCache, type ProviderReply } from '../../src/llm/client.ts';
import { createFakeLlm } from '../../src/llm/providers/fake.ts';
import { createSarvam } from '../../src/llm/providers/sarvam.ts';
import { LABEL_SCHEMA } from '../../src/llm/schema.ts';
import { maskText } from '../../src/read/mask.ts';
import type { ReadContext } from '../../src/read/reader.ts';

const none = { type: 'none', offset_days: null, weekday: 'none', day_of_month: null, month: null };
const LABELS = JSON.stringify({
  language: 'en', intents: ['reschedule'], day: { ...none, type: 'offset', offset_days: 1 }, slot: 'evening',
  hour_from: null, hour_to: null, rto_reason: 'none', address_present: false, confidence: 'high',
});
const ok = (usage = { input: 1800, cached: 0, output: 130 }): ProviderReply => ({ kind: 'ok', content: LABELS, refusal: null, usage });
const PRICES = { in: 10, cached: 0.25, out: 25 };

const facts = { reasonCode: 'CUSTOMER_NOT_REACHABLE', itemName: 'Earbuds', brand: 'boAt', lastQuestion: 'day and slot', proposalSummary: null, history: [] };
let counter = 0;
// Each call gets a different message, so the answer cache does not hide it.
const msg = () => maskText(`tomorrow evening please ${counter++}`, []);
const ctx = (deadlineAt = now().getTime() + 60_000): ReadContext => ({ customerNames: [], deadlineAt, llmFacts: async () => facts });

function setup(answer: (user: string) => ProviderReply | Promise<ProviderReply> = () => ok(), o: { cap?: number } = {}) {
  let t = 0;
  const provider = createFakeLlm(answer);
  const client = createLlmClient({ provider, prices: PRICES, dailyCapInr: o.cap ?? 10, timeoutMs: 6000, ms: () => t });
  return { provider, client, advance: (ms: number) => void (t += ms) };
}

afterEach(() => useRealClock());

describe('7.7 the Sarvam request', () => {
  it('posts the schema, temperature 0 and 300 tokens with the subscription key', async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    const fetch = (async (url: string, init: RequestInit) => {
      seen.push({ url, init });
      return new Response(JSON.stringify({
        choices: [{ message: { content: LABELS, refusal: null }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1812, completion_tokens: 121, total_tokens: 1933, prompt_tokens_details: { cached_tokens: 1024 } },
      }), { status: 200 });
    }) as typeof globalThis.fetch;
    const sarvam = createSarvam({ apiKey: 'sk_test', model: 'sarvam-105b-conversations', fetch });
    const reply = await sarvam.complete({ system: 'SYS', user: 'USER', schema: LABEL_SCHEMA, timeoutMs: 6000 });

    expect(seen[0]!.url).toBe('https://api.sarvam.ai/v1/chat/completions');
    expect((seen[0]!.init.headers as Record<string, string>)['api-subscription-key']).toBe('sk_test');
    const body = JSON.parse(String(seen[0]!.init.body));
    expect(body).toMatchObject({
      model: 'sarvam-105b-conversations', temperature: 0, max_tokens: 300,
      messages: [{ role: 'system', content: 'SYS' }, { role: 'user', content: 'USER' }],
      response_format: { type: 'json_schema', json_schema: { strict: true, schema: LABEL_SCHEMA } },
    });
    expect(reply).toEqual({ kind: 'ok', content: LABELS, refusal: null, usage: { input: 1812, cached: 1024, output: 121 } });
  });

  it('reads 402, 429 and 5xx as HTTP errors', async () => {
    for (const status of [402, 429, 503]) {
      const fetch = (async () => new Response('{"error":{}}', { status })) as typeof globalThis.fetch;
      const r = await createSarvam({ apiKey: 'k', model: 'm', fetch }).complete({ system: '', user: '', schema: {}, timeoutMs: 100 });
      expect(r).toEqual({ kind: 'http_error', status });
    }
  });

  it('gives up after the timeout', async () => {
    const fetch = ((_u: string, init: RequestInit) => new Promise((_res, rej) => {
      init.signal!.addEventListener('abort', () => rej(init.signal!.reason));
    })) as typeof globalThis.fetch;
    const r = await createSarvam({ apiKey: 'k', model: 'm', fetch }).complete({ system: '', user: '', schema: {}, timeoutMs: 30 });
    expect(r).toEqual({ kind: 'timeout' });
  });

  it('reads a network error as an HTTP error with status 0', async () => {
    const fetch = (async () => { throw new TypeError('fetch failed'); }) as typeof globalThis.fetch;
    const r = await createSarvam({ apiKey: 'k', model: 'm', fetch }).complete({ system: '', user: '', schema: {}, timeoutMs: 100 });
    expect(r).toEqual({ kind: 'http_error', status: 0 });
  });
});

describe('7.9 cost record', () => {
  it('saves tokens, latency and the cost in rupees', async () => {
    const { client } = setup(() => ok({ input: 1800, cached: 800, output: 130 }));
    const a = await client.read(msg(), ctx());
    expect(a.result?.intents).toEqual(['reschedule']);
    // (1000 × 10 + 800 × 0.25 + 130 × 25) / 1e6
    expect(a.call).toMatchObject({ provider: 'fake', promptVersion: 'v1', inputTokens: 1800, cachedTokens: 800, outputTokens: 130, result: 'ok' });
    expect(a.call!.costInr).toBeCloseTo(0.01345, 5);
    expect(client.status().spentTodayInr).toBeCloseTo(0.01345, 5);
  });
});

describe('7.8 timeouts, retries and fallback', () => {
  it('calls once, with the timeout, and never retries', async () => {
    const { client, provider } = setup(() => ({ kind: 'timeout' }));
    const a = await client.read(msg(), ctx());
    expect(a.result).toBeNull();
    expect(a.call?.result).toBe('timeout');
    expect(provider.requests).toHaveLength(1);
    expect(provider.requests[0]!.timeoutMs).toBe(6000);
  });

  it.each([
    ['a 429', { kind: 'http_error', status: 429 } as ProviderReply, 'http_error'],
    ['a 5xx', { kind: 'http_error', status: 502 } as ProviderReply, 'http_error'],
    ['bad JSON', { kind: 'ok', content: '{"intents":', refusal: null, usage: { input: 10, cached: 0, output: 5 } } as ProviderReply, 'bad_json'],
    ['a refusal', { kind: 'ok', content: '', refusal: 'I cannot help', usage: { input: 10, cached: 0, output: 5 } } as ProviderReply, 'refused'],
  ])('falls back to the local reader after %s', async (_n, reply, result) => {
    const { client } = setup(() => reply);
    const a = await client.read(msg(), ctx());
    expect(a.result).toBeNull();
    expect(a.call?.result).toBe(result);
  });

  it('does not call with under 10 s left before the request deadline', async () => {
    const { client, provider } = setup();
    const a = await client.read(msg(), ctx(now().getTime() + 9_000));
    expect(a).toMatchObject({ result: null, call: null, skipped: 'deadline' });
    expect(provider.requests).toHaveLength(0);
  });

  it('5 failures in 60 s: local reader only for the next 60 s', async () => {
    let fail = true;
    const { client, provider, advance } = setup(() => (fail ? { kind: 'http_error', status: 503 } : ok()));
    for (let i = 0; i < 5; i++) {
      await client.read(msg(), ctx());
      advance(5_000);
    }
    fail = false;
    expect((await client.read(msg(), ctx())).skipped).toBe('paused');
    expect(client.status().off).toBe('paused');
    advance(60_000);
    expect((await client.read(msg(), ctx())).result).not.toBeNull();
    expect(provider.requests).toHaveLength(6);
  });

  it('4 failures spread over more than 60 s do not pause', async () => {
    const { client, advance } = setup(() => ({ kind: 'timeout' }));
    for (let i = 0; i < 8; i++) {
      await client.read(msg(), ctx());
      advance(16_000);
    }
    expect(client.status().off).toBeNull();
  });

  it('402: local reader only until the next restart', async () => {
    let first = true;
    const { client, provider, advance } = setup(() => (first ? ((first = false), { kind: 'http_error', status: 402 }) : ok()));
    await client.read(msg(), ctx());
    advance(24 * 3600_000);
    expect((await client.read(msg(), ctx())).skipped).toBe('credit');
    expect(client.status().off).toBe('credit');
    expect(provider.requests).toHaveLength(1);
  });

  it('more than 50 calls in 60 s: the extra messages go to the local reader', async () => {
    const { client, provider, advance } = setup();
    for (let i = 0; i < 50; i++) expect((await client.read(msg(), ctx())).result).not.toBeNull();
    expect((await client.read(msg(), ctx())).skipped).toBe('rate');
    advance(61_000);
    expect((await client.read(msg(), ctx())).result).not.toBeNull();
    expect(provider.requests).toHaveLength(51);
  });
});

describe('7.8 daily cap', () => {
  it('reaching the cap means local reader only until midnight IST', async () => {
    fixClock('2026-12-23T23:00:00+05:30');
    // 0.05 rupees a call: 1000 in × 10 + 1600 out × 25 = 50,000 / 1e6
    const { client, provider } = setup(() => ok({ input: 1000, cached: 0, output: 1600 }), { cap: 0.1 });
    await client.read(msg(), ctx());
    await client.read(msg(), ctx());
    expect((await client.read(msg(), ctx())).skipped).toBe('cap');
    expect(client.status().off).toBe('cap');
    expect(provider.requests).toHaveLength(2);

    fixClock('2026-12-24T00:00:01+05:30');
    expect((await client.read(msg(), ctx())).result).not.toBeNull();
    expect(client.status().spentTodayInr).toBeCloseTo(0.05, 5);
  });

  it('spending loaded after a restart still counts', async () => {
    fixClock('2026-12-23T12:00:00+05:30');
    const { client, provider } = setup(() => ok(), { cap: 10 });
    client.addSpent(10);
    expect((await client.read(msg(), ctx())).skipped).toBe('cap');
    expect(provider.requests).toHaveLength(0);
  });
});

describe('answer cache', () => {
  it('a repeat of the same request costs nothing and makes no call', async () => {
    const provider = createFakeLlm(() => ok());
    const client = createLlmClient({ provider, prices: PRICES, dailyCapInr: 10, timeoutMs: 6000, cache: memoryCache() });
    const m = maskText('kal shaam ko bhejna', []);
    const first = await client.read(m, ctx());
    const second = await client.read(m, ctx());
    expect(provider.requests).toHaveLength(1);
    expect(second).toMatchObject({ call: null, cached: true });
    expect(second.result).toEqual(first.result);
  });

  it('a failed answer is not cached', async () => {
    let n = 0;
    const provider = createFakeLlm(() => (n++ === 0 ? { kind: 'timeout' } : ok()));
    const client = createLlmClient({ provider, prices: PRICES, dailyCapInr: 10, timeoutMs: 6000, cache: memoryCache() });
    const m = maskText('kal shaam ko bhejna', []);
    await client.read(m, ctx());
    expect((await client.read(m, ctx())).result).not.toBeNull();
    expect(provider.requests).toHaveLength(2);
  });
});

describe('the fake model', () => {
  it('answers with labels from the local reader, through the same checks', async () => {
    const provider = createFakeLlm();
    const client = createLlmClient({ provider, prices: PRICES, dailyCapInr: 10, timeoutMs: 6000 });
    const a = await client.read(maskText('parso subah bhej dena', []), ctx());
    expect(a.result).toMatchObject({ source: 'llm', day: { type: 'offset', offsetDays: 2 }, slot: 'morning' });
    expect(a.call?.result).toBe('ok');
  });
});
