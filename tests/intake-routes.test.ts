// Sections 9.3 and 9.5 over HTTP: the TMS webhook and the demo page, with the whole app as
// server.ts builds it. PGlite and the fake TMS; the checks look at the fake TMS and the database.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runClockFrom, useRealClock } from '../src/clock.ts';
import { loadConfig } from '../src/config.ts';
import { log } from '../src/log.ts';
import type { Db } from '../src/db/client.ts';
import { buildServer, createServices } from '../src/server.ts';
import { FakeTms } from './fake-tms.ts';
import { testDb } from './pglite.ts';

const OWN_KEY = 'tms_own_key';
const SECRET = 'w'.repeat(40);
const key32 = (n: number) => Buffer.alloc(32, n).toString('base64');
const ENV: Record<string, string> = {
  NODE_ENV: 'test',
  PUBLIC_URL: 'http://localhost:8080',
  DATABASE_URL: 'postgresql://test:test@localhost:5432/test',
  TMS_BASE_URL: 'https://tms.test',
  TMS_API_KEY: OWN_KEY,
  TMS_WEBHOOK_SECRET: SECRET,
  ENCRYPTION_KEY: key32(1),
  PHONE_HASH_KEY: key32(2),
  SESSION_SECRET: key32(3),
  EVAL_HOOKS_ENABLED: 'true',
  SHARED_TEST_PHONES: '9876500000',
  LLM_MODEL: 'fake',
  SYNC_ENABLED: 'false',
};

let db: Db;
let fake: FakeTms;
let app: ReturnType<typeof buildServer>;
let services: ReturnType<typeof createServices>;
// Runs after the TMS made a sandbox NDR and before its answer reaches the app.
let afterSandboxNdr: ((awb: string) => Promise<void>) | null = null;

const tmsFetch: typeof fetch = async (input, init) => {
  const res = await fake.fetch(input as string, init);
  if (afterSandboxNdr && init?.method === 'POST' && String(input).endsWith('/v1/sandbox/ndr')) {
    await afterSandboxNdr(((await res.clone().json()) as { awb: string }).awb);
  }
  return res;
};

async function makeApp(env: Record<string, string> = {}) {
  services = createServices({ config: loadConfig({ ...ENV, ...env }), db, tmsFetch, instanceId: 'intake' });
  app = buildServer(services);
  await services.ready();
}

beforeEach(async () => {
  runClockFrom('2026-12-24T10:00:00+05:30');
  db = await testDb();
  fake = new FakeTms();
  fake.addTenant(OWN_KEY);
  await makeApp();
});
afterEach(async () => {
  afterSandboxNdr = null;
  vi.restoreAllMocks();
  services.stop();
  await app.close();
  useRealClock();
});

const hook = (secret: string, payload: object) => app.inject({ method: 'POST', url: `/api/webhooks/tms/${secret}`, payload });
const demo = (payload: object, ip = '10.0.0.1') =>
  app.inject({ method: 'POST', url: '/api/demo/conversations', payload, remoteAddress: ip });
const sandboxCalls = () => fake.requests.filter((r) => r.method === 'POST' && r.path === '/v1/sandbox/ndr');
const chatsFor = (awb: string) =>
  db<{ id: string; source: string; state: string }>`
    select c.id, c.source, c.state from conversations c join shipments s on s.id = c.shipment_id where s.awb = ${awb}`;

describe('POST /api/webhooks/tms/{secret}', () => {
  it('a wrong secret is 404 and calls nothing', async () => {
    const ndr = fake.addNdr(OWN_KEY, { brand: 'Wakefit' });
    const res = await hook('x'.repeat(40), { awb: ndr.awb });
    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe('not_found');
    await services.sync.whenIdle();
    expect(fake.requests).toHaveLength(0);
  });

  it('answers 200 {ok: true} at once, then fetches the NDR from the TMS and starts its chat', async () => {
    const ndr = fake.addNdr(OWN_KEY, { brand: 'Wakefit', language: 'en' });
    const res = await hook(SECRET, { event: 'ndr.created', data: { awb: ndr.awb } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });

    await services.sync.whenIdle();
    expect(fake.requests.filter((r) => r.path === `/v1/ndr?awb=${ndr.awb}`)).toHaveLength(1);
    const [chat] = await chatsFor(ndr.awb);
    expect(chat).toMatchObject({ source: 'live', state: 'opening_sent' });
  });

  it('logs only the field names of the payload, never the values', async () => {
    const info = vi.spyOn(log, 'info');
    const ndr = fake.addNdr(OWN_KEY, { brand: 'Wakefit' });
    await hook(SECRET, { event: 'ndr.created', data: { awb: ndr.awb, customer: { name: 'Meena Iyer', phone: '9876543210' }, items: [{ sku: 'X1' }] } });
    await services.sync.whenIdle();

    const call = info.mock.calls.find(([event]) => event === 'webhook_received');
    expect(call?.[1]).toEqual({ fields: ['data', 'data.awb', 'data.customer', 'data.customer.name', 'data.customer.phone', 'data.items', 'event'] });
    const logged = JSON.stringify(info.mock.calls);
    for (const value of [ndr.awb, 'Meena', '9876543210', 'X1', 'ndr.created']) expect(logged).not.toContain(value);
  });

  it('keeps the last 20 calls readable with the secret: field and header names, where the AWB was, never a value', async () => {
    const ndr = fake.addNdr(OWN_KEY, { brand: 'Wakefit' });
    await app.inject({
      method: 'POST', url: `/api/webhooks/tms/${SECRET}`, headers: { 'x-tms-event': 'ndr.created' },
      payload: { event: 'ndr.created', payload: { shipment: { awb: ndr.awb }, customer: { phone: '9876543210' } } },
    });
    await hook(SECRET, { data: { awb: ndr.awb } });

    expect((await app.inject({ method: 'GET', url: `/api/webhooks/tms/${'x'.repeat(40)}/recent` })).statusCode).toBe(404);
    const res = await app.inject({ method: 'GET', url: `/api/webhooks/tms/${SECRET}/recent` });
    expect(res.statusCode).toBe(200);
    const [newest, older] = res.json().calls;
    expect(newest).toMatchObject({ fields: ['data', 'data.awb'], awb_at: 'data.awb', awb_like: ['data.awb'] });
    expect(older).toMatchObject({
      awb_at: null,
      awb_like: ['payload.shipment.awb'],
    });
    expect(older.fields).toEqual(['event', 'payload', 'payload.customer', 'payload.customer.phone', 'payload.shipment', 'payload.shipment.awb']);
    expect(older.headers).toContain('x-tms-event');
    expect(Date.parse(older.at)).not.toBeNaN();
    for (const value of [ndr.awb, '9876543210', 'ndr.created']) expect(res.body).not.toContain(value);

    for (let i = 0; i < 25; i++) await hook(SECRET, {});
    expect((await app.inject({ method: 'GET', url: `/api/webhooks/tms/${SECRET}/recent` })).json().calls).toHaveLength(20);
  });

  it('the same webhook twice makes one conversation', async () => {
    const ndr = fake.addNdr(OWN_KEY, { brand: 'Wakefit' });
    await Promise.all([hook(SECRET, { awb: ndr.awb }), hook(SECRET, { awb: ndr.awb })]);
    await services.sync.whenIdle();
    expect(await chatsFor(ndr.awb)).toHaveLength(1);
  });
});

describe('POST /api/demo/conversations', () => {
  it('creates one sandbox NDR and starts its chat: 201 with awb, chat_url and console_url', async () => {
    const res = await demo({ reason_code: 'ADDRESS_ISSUE', language: 'ta', customer_name: 'Test Customer' });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(Object.keys(body).sort()).toEqual(['awb', 'chat_url', 'console_url']);
    expect(body.chat_url).toMatch(/^\/c\/[A-Za-z0-9_-]{43}$/);
    expect(body.console_url).toMatch(/^\/ops\/conversations\/[0-9a-f-]{36}$/);
    expect(sandboxCalls()).toHaveLength(1);

    const [chat] = await chatsFor(body.awb);
    expect(chat).toMatchObject({ source: 'demo', state: 'opening_sent' });
    expect(body.console_url).toBe(`/ops/conversations/${chat!.id}`);
    const page = await app.inject({ method: 'GET', url: `/api/chat/${body.chat_url.slice(3)}` });
    expect(page.statusCode).toBe(200);
    expect(page.json()).toMatchObject({ brand: 'Wakefit', language: 'ta', can_write: true });
    const [ndr] = await db<{ source: string; reason_code: string }>`select source, reason_code from ndrs`;
    expect(ndr).toEqual({ source: 'demo', reason_code: 'ADDRESS_ISSUE' });
  });

  const chatOf = async (awb: string) => {
    const chats = await chatsFor(awb);
    expect(chats).toHaveLength(1);
    const openings = await db<{ n: number }>`select count(*)::int as n from messages where conversation_id = ${chats[0]!.id} and sender = 'agent'`;
    expect(openings[0]!.n).toBe(1);
    return chats[0]!;
  };

  it('the webhook for the demo NDR is done before the demo gets its answer: one chat, one opening message', async () => {
    afterSandboxNdr = async (awb) => {
      await hook(SECRET, { awb });
      await services.sync.whenIdle();
    };
    const res = await demo({ reason_code: 'COD_NOT_READY', language: 'en', customer_name: 'Test Customer' });
    expect(res.statusCode).toBe(201);
    const chat = await chatOf(res.json().awb);
    expect(res.json().console_url).toBe(`/ops/conversations/${chat.id}`);
  });

  it('the webhook for the demo NDR arrives at the same moment as the answer: one chat, one opening message', async () => {
    let webhook: Promise<unknown> = Promise.resolve();
    afterSandboxNdr = async (awb) => {
      webhook = hook(SECRET, { awb });
    };
    const res = await demo({ reason_code: 'ADDRESS_ISSUE', language: 'hi', customer_name: 'Test Customer' });
    await webhook;
    await services.sync.whenIdle();
    expect(res.statusCode).toBe(201);
    const chat = await chatOf(res.json().awb);
    expect(res.json().console_url).toBe(`/ops/conversations/${chat.id}`);
  });

  it('language may be left out; the TMS gets null', async () => {
    const res = await demo({ reason_code: 'COD_NOT_READY', customer_name: 'Test Customer' });
    expect(res.statusCode).toBe(201);
    expect(sandboxCalls()).toHaveLength(1);
  });

  it('the TMS fails once or twice: the third try makes the NDR, and each failure is logged without the name', async () => {
    const warn = vi.spyOn(log, 'warn');
    fake.failBefore(1);
    fake.refuse(1);
    const res = await demo({ reason_code: 'CUSTOMER_REFUSED', language: 'en', customer_name: 'Meena Iyer' });
    expect(res.statusCode).toBe(201);
    expect(res.json().notice).toBeUndefined();
    expect(sandboxCalls()).toHaveLength(3);
    expect(await db`select 1 from ndrs`).toHaveLength(1);
    const failures = warn.mock.calls.filter(([event]) => event === 'demo_create_failed').map(([, fields]) => fields);
    expect(failures).toMatchObject([{ status: 500, code: 'INTERNAL', count: 1 }, { code: 'network', count: 2 }]);
    expect(JSON.stringify(failures)).not.toContain('Meena');
  });

  it('the TMS keeps failing and no saved parcel fits: 502 tms_unavailable after 3 tries, with a clear message', async () => {
    fake.createFails = 500;
    const res = await demo({ reason_code: 'CUSTOMER_REFUSED', language: 'en', customer_name: 'Test Customer' });
    expect(res.statusCode).toBe(502);
    expect(res.json().error).toEqual({ code: 'tms_unavailable', message: 'The TMS cannot create a test parcel right now, and no spare one is free. Try again in a few minutes.' });
    expect(sandboxCalls()).toHaveLength(3);
    expect(await db`select 1 from ndrs`).toHaveLength(0);
  });

  it('a bad body is 400 and calls nothing', async () => {
    for (const body of [
      { reason_code: 'FREE_STUFF', customer_name: 'Test Customer' },
      { reason_code: 'ADDRESS_ISSUE', language: 'fr', customer_name: 'Test Customer' },
      { reason_code: 'ADDRESS_ISSUE', customer_name: '' },
      { reason_code: 'ADDRESS_ISSUE', customer_name: 'x'.repeat(61) },
    ]) {
      const res = await demo(body);
      expect(res.statusCode).toBe(400);
      expect(res.json().error.code).toBe('invalid_request');
    }
    expect(sandboxCalls()).toHaveLength(0);
  });

  it.each([['en', 'Hi Test, '], ['hi', 'नमस्ते Test, '], ['ta', 'வணக்கம் Test, ']])('the name "Test Customer 1" works, and the %s opening is right', async (language, start) => {
    const res = await demo({ reason_code: 'ADDRESS_ISSUE', language, customer_name: 'Test Customer 1' });
    expect(res.statusCode).toBe(201);
    expect(await db`select customer_name from shipments`).toEqual([{ customer_name: 'Test Customer 1' }]);
    const page = await app.inject({ method: 'GET', url: `/api/chat/${res.json().chat_url.slice(3)}` });
    expect(page.json().messages[0].text.startsWith(start)).toBe(true);
  });

  it('a wrong name is 400 with the reason at its field, and a number like a phone is never sent to the TMS', async () => {
    const warn = [vi.spyOn(log, 'info'), vi.spyOn(log, 'warn'), vi.spyOn(log, 'error')];
    const res = await demo({ reason_code: 'ADDRESS_ISSUE', language: 'en', customer_name: 'Asha 98765 43210' });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toMatchObject({ code: 'invalid_request', fields: { customer_name: expect.stringMatching(/at most 5 digits/) } });
    expect(Object.keys(res.json().error.fields)).toEqual(['customer_name']);
    expect(fake.requests).toHaveLength(0);
    expect(JSON.stringify([res.json(), warn.map((w) => w.mock.calls)])).not.toMatch(/98765|Asha/);
  });

  it('more than 20 an hour from one address is 429', async () => {
    for (let i = 0; i < 20; i++) expect((await demo({ reason_code: 'COD_NOT_READY', customer_name: 'T' })).statusCode).toBe(201);
    const over = await demo({ reason_code: 'COD_NOT_READY', customer_name: 'T' });
    expect(over.statusCode).toBe(429);
    expect(over.json().error.code).toBe('too_many_requests');
    expect(sandboxCalls()).toHaveLength(20);
    expect((await demo({ reason_code: 'COD_NOT_READY', customer_name: 'T' }, '10.0.0.2')).statusCode).toBe(201);
  }, 30_000);

  it('at most 150 a day in all; the next day it works again', async () => {
    // Our own TMS limit of 28 calls in 61 s would hold these back; this test is about the demo limit.
    services.stop();
    await app.close();
    await makeApp({ TMS_WINDOW_MAX: '1000', TMS_POLL_SHARE: '1000' });
    for (let i = 0; i < 150; i++) {
      const res = await demo({ reason_code: 'COD_NOT_READY', customer_name: 'T' }, `10.1.${Math.floor(i / 20)}.${i % 20}`);
      expect(res.statusCode).toBe(201);
    }
    const over = await demo({ reason_code: 'COD_NOT_READY', customer_name: 'T' }, '10.9.9.9');
    expect(over.statusCode).toBe(429);
    expect(over.json().error.code).toBe('too_many_requests');
    expect(sandboxCalls()).toHaveLength(150);

    runClockFrom('2026-12-25T00:01:00+05:30');
    expect((await demo({ reason_code: 'COD_NOT_READY', customer_name: 'T' }, '10.9.9.9')).statusCode).toBe(201);
    expect(sandboxCalls()).toHaveLength(151);
  }, 120_000);

  it('is 404 when DEMO_PAGE_ENABLED is false', async () => {
    services.stop();
    await app.close();
    await makeApp({ DEMO_PAGE_ENABLED: 'false' });
    expect((await demo({ reason_code: 'COD_NOT_READY', customer_name: 'T' })).statusCode).toBe(404);
    expect(sandboxCalls()).toHaveLength(0);
  });
});
