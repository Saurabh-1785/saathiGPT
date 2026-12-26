// Section 9.2: both test hooks over HTTP, with the exact request and response shapes and every
// error in the tables. Real Postgres (PGlite), the fake TMS, and the whole app as server.ts builds it.
// The checks look at the fake TMS and the database, not only at the reply text.
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runClockFrom, useRealClock } from '../src/clock.ts';
import { loadConfig } from '../src/config.ts';
import type { Db } from '../src/db/client.ts';
import { buildServer, createServices } from '../src/server.ts';
import { FakeTms } from './fake-tms.ts';
import { testDb } from './pglite.ts';

const OWN_KEY = 'tms_own_key';
const JUDGE_KEY = 'judge_key_never_seen_before';
const SHARED_PHONE = '9876500000';
const key32 = (n: number) => Buffer.alloc(32, n).toString('base64');

const ENV: Record<string, string> = {
  NODE_ENV: 'test',
  PUBLIC_URL: 'http://localhost:8080',
  DATABASE_URL: 'postgresql://test:test@localhost:5432/test',
  TMS_BASE_URL: 'https://tms.test',
  TMS_API_KEY: OWN_KEY,
  TMS_WEBHOOK_SECRET: 's'.repeat(32),
  ENCRYPTION_KEY: key32(1),
  PHONE_HASH_KEY: key32(2),
  SESSION_SECRET: key32(3),
  EVAL_HOOKS_ENABLED: 'true',
  SHARED_TEST_PHONES: SHARED_PHONE,
  LLM_MODEL: 'fake',
  SYNC_ENABLED: 'false',
};

let db: Db;
let fake: FakeTms;
let app: ReturnType<typeof buildServer>;

async function makeApp(env: Record<string, string | undefined> = {}) {
  const services = createServices({ config: loadConfig({ ...ENV, ...env }), db, tmsFetch: fake.fetch, instanceId: 'hooks' });
  app = buildServer(services);
  await services.ready();
  return services;
}

const start = (payload: unknown) => app.inject({ method: 'POST', url: '/api/eval/conversations', payload: payload as object });
const send = (id: string, payload: unknown) =>
  app.inject({ method: 'POST', url: `/api/eval/conversations/${id}/messages`, payload: payload as object });
const say = async (id: string, text: string) => {
  const res = await send(id, { text });
  expect(res.statusCode).toBe(200);
  return (res.json().messages as { text: string }[]).map((m) => m.text);
};

function expectError(res: Awaited<ReturnType<typeof start>>, status: number, code: string) {
  expect(res.statusCode).toBe(status);
  const body = res.json();
  expect(Object.keys(body)).toEqual(['error']);
  expect(body.error.code).toBe(code);
  expect(typeof body.error.message).toBe('string');
}

// The start shape is exactly {conversation_id, messages: [{text}]}.
function expectStartShape(body: any) {
  expect(Object.keys(body).sort()).toEqual(['conversation_id', 'messages']);
  expect(body.conversation_id).toMatch(/^[0-9a-f-]{36}$/);
  for (const m of body.messages) expect(Object.keys(m)).toEqual(['text']);
}

const bookings = (key: string, awb: string) => fake.shipment(key, awb)!.timeline.filter((e) => e.event === 'REATTEMPT_SCHEDULED');
const conv = async (id: string) =>
  (await db<{ state: string; close_reason: string | null; source: string }>`select state, close_reason, source from conversations where id = ${id}`)[0]!;

beforeEach(async () => {
  runClockFrom('2026-12-23T10:00:00+05:30');
  db = await testDb();
  fake = new FakeTms();
  fake.addTenant(OWN_KEY);
  fake.addTenant(JUDGE_KEY);
});

afterEach(async () => {
  await app?.close();
  useRealClock();
});

describe('POST /api/eval/conversations', () => {
  it('starts a chat with a key we have never seen, for a brand that is not seeded, and books it', async () => {
    await makeApp();
    const ndr = fake.addNdr(JUDGE_KEY, { brand: 'Zestora Home', name: 'Kavya Iyer' });

    const res = await start({ awb: ndr.awb, tms_api_key: JUDGE_KEY });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expectStartShape(body);
    expect(body.messages).toHaveLength(1);
    expect(body.messages[0].text).toContain('Kavya');
    expect(body.messages[0].text).toContain('Zestora Home');
    // The only TMS call at the start is the NDR lookup (section 3.7, step 4).
    expect(fake.requests.map((r) => `${r.method} ${r.path}`)).toEqual([`GET /v1/ndr?awb=${ndr.awb}`]);

    // A new eval tenant, its key stored only as a hash and encrypted.
    const tenants = await db<{ kind: string; api_key_hash: string; api_key_enc: string }>`select kind, api_key_hash, api_key_enc from tenants`;
    const judge = tenants.find((t) => t.kind === 'eval')!;
    expect(judge.api_key_hash).toBe(createHash('sha256').update(JUDGE_KEY).digest('hex'));
    expect(judge.api_key_enc).not.toContain(JUDGE_KEY);
    expect((await db`select 1 from brands where name = 'Zestora Home'`).length).toBe(1);

    const id = body.conversation_id;
    expect((await say(id, 'tomorrow morning please'))[0]).toMatch(/Thu 24 Dec/);
    expect(await say(id, 'yes')).toEqual([expect.stringMatching(/^Done\. Delivery is booked for/)]);

    // Written with the judge's key, once.
    expect(fake.shipment(JUDGE_KEY, ndr.awb)!.next_attempt).toEqual({ date: '2026-12-24', slot: 'morning' });
    expect(bookings(JUDGE_KEY, ndr.awb)).toHaveLength(1);
    expect(fake.requests.every((r) => r.key === JUDGE_KEY)).toBe(true);
    expect(fake.requests.filter((r) => r.method === 'POST')).toHaveLength(1);
  });

  it('works for two new brands whose names give the same brand key', async () => {
    await makeApp();
    const a = fake.addNdr(JUDGE_KEY, { brand: 'Zen Home' });
    const b = fake.addNdr(JUDGE_KEY, { brand: 'zen-home' });
    expect((await start({ awb: a.awb, tms_api_key: JUDGE_KEY })).statusCode).toBe(200);
    expect((await start({ awb: b.awb, tms_api_key: JUDGE_KEY })).statusCode).toBe(200);
    expect((await db`select key from brands where name in ('Zen Home', 'zen-home')`).length).toBe(2);
  });

  it('uses the tenant we already have for our own key', async () => {
    await makeApp();
    const ndr = fake.addNdr(OWN_KEY, { brand: 'Wakefit' });
    expect((await start({ awb: ndr.awb, tms_api_key: OWN_KEY })).statusCode).toBe(200);
    expect(await db`select kind from tenants`).toEqual([{ kind: 'own' }]);
  });

  it('400 invalid_request when awb or tms_api_key is missing, empty or not text', async () => {
    await makeApp();
    for (const payload of [{}, { awb: 'DLV1' }, { tms_api_key: JUDGE_KEY }, { awb: '', tms_api_key: JUDGE_KEY },
      { awb: '   ', tms_api_key: JUDGE_KEY }, { awb: 'DLV1', tms_api_key: '' }, { awb: 123, tms_api_key: JUDGE_KEY }, []]) {
      expectError(await start(payload), 400, 'invalid_request');
    }
    const broken = await app.inject({
      method: 'POST', url: '/api/eval/conversations', headers: { 'content-type': 'application/json' }, payload: '{"awb": ',
    });
    expectError(broken, 400, 'invalid_request');
    expect(fake.requests).toHaveLength(0);
  });

  it('400 invalid_request for text that cannot be stored or sent: a NUL, a broken character, a line break in the key', async () => {
    await makeApp();
    const { awb } = fake.addNdr(JUDGE_KEY);
    const good = { awb, tms_api_key: JUDGE_KEY };
    for (const bad of [{ awb: `${awb}\0` }, { awb: `\0${awb}` }, { awb: `${awb}\ud800` }, { awb: '\udc00\ud800' }, { tms_api_key: `judge\nkey` }, { tms_api_key: `judge\r\nx-other: 1` },
      { tms_api_key: 'judge\0key' }, { tms_api_key: 'judge\ud800key' }, { tms_api_key: 'कुंजी' }]) {
      expectError(await start({ ...good, ...bad }), 400, 'invalid_request');
    }
    expect(fake.requests).toHaveLength(0);
    // The end of a pasted line is not a mistake.
    expect((await start({ awb: ` ${awb}\n`, tms_api_key: `${JUDGE_KEY}\n` })).statusCode).toBe(200);
  });

  it('401 tms_key_rejected when the TMS refuses the key, and no tenant is saved', async () => {
    await makeApp();
    const ndr = fake.addNdr(JUDGE_KEY);
    expectError(await start({ awb: ndr.awb, tms_api_key: 'wrong_key' }), 401, 'tms_key_rejected');
    expect(await db`select kind from tenants`).toEqual([{ kind: 'own' }]);
  });

  it('404 ndr_not_found when the TMS has no NDR for the AWB', async () => {
    await makeApp();
    expectError(await start({ awb: 'DLVNOSUCH0001', tms_api_key: JUDGE_KEY }), 404, 'ndr_not_found');
  });

  it('502 tms_unavailable when the TMS still fails after the retries inside the deadline', async () => {
    await makeApp({ EVAL_DEADLINE_MS: '3000' });
    const ndr = fake.addNdr(JUDGE_KEY);
    fake.failBefore(99, 'read');
    expectError(await start({ awb: ndr.awb, tms_api_key: JUDGE_KEY }), 502, 'tms_unavailable');
    expect(fake.requests.length).toBeGreaterThan(1);
    expect(await db`select 1 from conversations`).toHaveLength(0);
  });

  it('a random 500 on the lookup is retried', async () => {
    await makeApp();
    const ndr = fake.addNdr(JUDGE_KEY);
    fake.failBefore(1, 'read');
    expect((await start({ awb: ndr.awb, tms_api_key: JUDGE_KEY })).statusCode).toBe(200);
  });

  it('the same AWB again before the customer writes returns the same conversation and opening', async () => {
    await makeApp();
    const ndr = fake.addNdr(JUDGE_KEY);
    const first = (await start({ awb: ndr.awb, tms_api_key: JUDGE_KEY })).json();
    const second = (await start({ awb: ndr.awb, tms_api_key: JUDGE_KEY })).json();
    expect(second).toEqual(first);
    expect(await db`select 1 from conversations`).toHaveLength(1);
  });

  it('the same AWB again after the customer wrote supersedes the old chat', async () => {
    await makeApp();
    const ndr = fake.addNdr(JUDGE_KEY);
    const old = (await start({ awb: ndr.awb, tms_api_key: JUDGE_KEY })).json().conversation_id;
    await say(old, 'tomorrow');
    const fresh = (await start({ awb: ndr.awb, tms_api_key: JUDGE_KEY })).json();
    expectStartShape(fresh);
    expect(fresh.conversation_id).not.toBe(old);
    expect(fresh.messages).toHaveLength(1);
    expect(await conv(old)).toMatchObject({ state: 'closed', close_reason: 'superseded' });
    expectError(await send(old, { text: 'evening' }), 409, 'conversation_superseded');
    expect((await say(fresh.conversation_id, 'tomorrow evening'))[0]).toMatch(/Thu 24 Dec/);
  });

  it('a closed NDR starts with "already arranged"', async () => {
    await makeApp();
    const ndr = fake.addNdr(JUDGE_KEY);
    fake.closeNdr(JUDGE_KEY, ndr.awb);
    const body = (await start({ awb: ndr.awb, tms_api_key: JUDGE_KEY })).json();
    expectStartShape(body);
    expect(body.messages).toHaveLength(1);
    expect(await conv(body.conversation_id)).toMatchObject({ state: 'resolved' });
  });

  it('a phone that opted out gets 200 with no messages, on the same AWB and on another', async () => {
    await makeApp();
    const a = fake.addNdr(JUDGE_KEY, { phone: '9811100001' });
    const b = fake.addNdr(JUDGE_KEY, { phone: '9811100001' });
    const id = (await start({ awb: a.awb, tms_api_key: JUDGE_KEY })).json().conversation_id;
    // One STOP confirmation, in the chat's language (section 6.1).
    expect(await say(id, 'STOP')).toEqual([expect.stringMatching(/^(You will not get any more messages|अब आपको हमारी ओर से)/)]);
    expect(fake.shipment(JUDGE_KEY, a.awb)!.opted_out).toBe(true);

    for (const awb of [a.awb, b.awb]) {
      const res = await start({ awb, tms_api_key: JUDGE_KEY });
      expect(res.statusCode).toBe(200);
      expectStartShape(res.json());
      expect(res.json().messages).toEqual([]);
    }
  });

  it('a STOP on one sandbox NDR does not silence another NDR with the shared sandbox phone', async () => {
    await makeApp();
    const a = fake.addNdr(JUDGE_KEY, { phone: SHARED_PHONE });
    const b = fake.addNdr(JUDGE_KEY, { phone: SHARED_PHONE });
    const first = (await start({ awb: a.awb, tms_api_key: JUDGE_KEY })).json().conversation_id;
    await say(first, 'STOP');
    const second = (await start({ awb: b.awb, tms_api_key: JUDGE_KEY })).json();
    expect(second.messages).toHaveLength(1);
    await say(second.conversation_id, 'tomorrow morning');
    expect((await say(second.conversation_id, 'yes'))[0]).toMatch(/^Done\./);
    expect(bookings(JUDGE_KEY, b.awb)).toHaveLength(1);
  });

  it('413 body_too_large over 4 KB', async () => {
    await makeApp();
    expectError(await start({ awb: 'A'.repeat(5000), tms_api_key: JUDGE_KEY }), 413, 'body_too_large');
  });

  it('allows 300 requests a minute from one IP, then 429 too_many_requests with Retry-After', async () => {
    await makeApp();
    for (let i = 0; i < 300; i++) expect((await start({})).statusCode).toBe(400);
    const res = await start({});
    expectError(res, 429, 'too_many_requests');
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
  });
});

describe('POST /api/eval/conversations/{id}/messages', () => {
  async function opened(o: Parameters<FakeTms['addNdr']>[1] = {}) {
    const ndr = fake.addNdr(JUDGE_KEY, o);
    const id: string = (await start({ awb: ndr.awb, tms_api_key: JUDGE_KEY })).json().conversation_id;
    return { awb: ndr.awb, id };
  }

  it('answers exactly {messages: [{text}]}', async () => {
    await makeApp();
    const { id } = await opened();
    const res = await send(id, { text: 'Haan, kal subah' });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(Object.keys(body)).toEqual(['messages']);
    expect(body.messages.length).toBeGreaterThan(0);
    for (const m of body.messages) expect(Object.keys(m)).toEqual(['text']);
  });

  it('400 invalid_request when text is missing, empty after trimming, or over 2,000 characters', async () => {
    await makeApp();
    const { id } = await opened();
    for (const payload of [{}, { text: '' }, { text: '   \n ' }, { text: 'a'.repeat(2001) }, { text: 7 }]) {
      expectError(await send(id, payload), 400, 'invalid_request');
    }
    expect((await send(id, { text: 'a'.repeat(2000) })).statusCode).toBe(200);
  });

  it('400 invalid_request for a NUL or a broken character in the text, and nothing is saved', async () => {
    await makeApp();
    const { id } = await opened({ reason: 'ADDRESS_ISSUE', city: 'Pune' });
    for (const text of ['kal\0 shaam', '\0', 'Flat 302, Rose \ud83d Villa, near SBI ATM, 411001', 'kal shaam \udc00']) expectError(await send(id, { text }), 400, 'invalid_request');
    expect(await db`select 1 from messages where sender = 'customer'`).toHaveLength(0);
    expect((await send(id, { text: 'kal shaam 😀' })).statusCode).toBe(200);
  });

  it.each([
    ['Hindi', 'मैं कल शाम को घर पर रहूँगा, पार्सल भेज दीजिए। '], ['Tamil', 'நாளை மாலை வீட்டில் இருப்பேன், பார்சலை அனுப்புங்கள். '],
  ])('a %s message of 2,000 characters is accepted, also when every letter is sent as \\uXXXX; 2,001 are not', async (_language, sentence) => {
    await makeApp();
    const { id } = await opened();
    const text = `${sentence.repeat(60).slice(0, 1999)}।`;
    expect(text).toHaveLength(2000);
    expect((await send(id, { text })).statusCode).toBe(200);
    const escaped = `{"text":"${[...text].map((c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`).join('')}"}`;
    expect(escaped.length).toBeGreaterThan(12_000);
    const res = await app.inject({ method: 'POST', url: `/api/eval/conversations/${id}/messages`, headers: { 'content-type': 'application/json' }, payload: escaped });
    expect(res.statusCode).toBe(200);
    expect((await db<{ body: string }>`select body from messages where sender = 'customer' order by seq`).map((m) => m.body)).toEqual([text, text]);
    expectError(await send(id, { text: `${text}।` }), 400, 'invalid_request');
  });

  it('404 not_found for an unknown id, a malformed id, and a chat that is not from the test hook', async () => {
    await makeApp();
    expectError(await send('5b0c9a52-7f0f-4c0e-9a51-0f6f5d1c2e11', { text: 'hi' }), 404, 'not_found');
    expectError(await send('not-a-uuid', { text: 'hi' }), 404, 'not_found');
    const { id } = await opened();
    await db`update conversations set source = 'live' where id = ${id}`;
    expectError(await send(id, { text: 'hi' }), 404, 'not_found');
  });

  it('after STOP every answer is an empty list', async () => {
    await makeApp();
    const { id } = await opened();
    expect(await say(id, 'stop')).toHaveLength(1);
    expect(await say(id, 'tomorrow morning')).toEqual([]);
    expect(await say(id, 'hello?')).toEqual([]);
  });

  it('while a person has taken over, the answer is an empty list', async () => {
    await makeApp();
    const { id } = await opened();
    const [user] = await db<{ id: string }>`insert into ops_users (email, name, password_hash) values ('a@x.test', 'Asha', 'x') returning id`;
    await db`update conversations set mode = 'human', assigned_to = ${user!.id} where id = ${id}`;
    expect(await say(id, 'tomorrow morning')).toEqual([]);
  });

  it('a second abusive message is answered with an empty list, and the TMS does not change', async () => {
    await makeApp();
    const { awb, id } = await opened();
    expect(await say(id, 'This is the worst company, go to hell')).toHaveLength(1);
    expect(await say(id, 'idiots')).toEqual([]);
    expect(fake.shipment(JUDGE_KEY, awb)).toMatchObject({ status: 'NDR', next_attempt: null, opted_out: false });
    expect(fake.requests.filter((r) => r.method === 'POST')).toEqual([]);
  });

  it('413 body_too_large over 16 KB, and nothing is saved', async () => {
    await makeApp();
    const { id } = await opened();
    expectError(await send(id, { text: 'a'.repeat(5000) }), 400, 'invalid_request');
    expectError(await send(id, { text: 'a'.repeat(17_000) }), 413, 'body_too_large');
    expect(await db`select 1 from messages where sender = 'customer'`).toHaveLength(0);
  });

  it('a lost TMS response makes one booking, and the reply says it is done', async () => {
    await makeApp();
    const { awb, id } = await opened();
    await say(id, 'tomorrow evening');
    fake.loseResponse(1, 'reattempt');
    expect(await say(id, 'yes')).toEqual(['Done. Delivery is booked for tomorrow, Thu 24 Dec, evening.']);

    const tries = fake.writesTo('reattempt');
    expect(tries).toHaveLength(2);
    expect(tries[0]!.status).toBe('dropped');
    expect(tries[1]!.idem).toBe(tries[0]!.idem);
    expect(bookings(JUDGE_KEY, awb)).toHaveLength(1);
    expect(fake.shipment(JUDGE_KEY, awb)!.next_attempt).toEqual({ date: '2026-12-24', slot: 'evening' });
    const rows = await db<{ id: string; status: string }>`select id, status from tms_writes`;
    expect(rows).toEqual([{ id: tries[0]!.idem, status: 'confirmed' }]);
    expect(await conv(id)).toMatchObject({ state: 'resolved' });
  });

  it('a TMS that keeps failing is not an error: 200 with write.noted and no booking', async () => {
    await makeApp({ EVAL_DEADLINE_MS: '8000' });
    const { awb, id } = await opened();
    await say(id, 'tomorrow evening');
    fake.failBefore(99, 'reattempt');
    expect(await say(id, 'yes')).toEqual([expect.stringMatching(/^I have noted this/)]);
    expect(bookings(JUDGE_KEY, awb)).toHaveLength(0);
    expect(new Set(fake.writesTo('reattempt').map((r) => r.idem)).size).toBe(1);
    expect(await conv(id)).toMatchObject({ state: 'write_pending' });
  });
});

describe('the flag', () => {
  it.each([['missing', undefined], ['false', 'false']])('S13: both hooks return 404 when EVAL_HOOKS_ENABLED is %s, also for a chat that exists', async (_name, value) => {
    await makeApp();
    const ndr = fake.addNdr(JUDGE_KEY);
    const id: string = (await start({ awb: ndr.awb, tms_api_key: JUDGE_KEY })).json().conversation_id;
    await app.close();
    const calls = fake.requests.length;

    await makeApp({ EVAL_HOOKS_ENABLED: value });
    expectError(await start({ awb: ndr.awb, tms_api_key: JUDGE_KEY }), 404, 'not_found');
    expectError(await send(id, { text: 'tomorrow morning' }), 404, 'not_found');
    expect(fake.requests).toHaveLength(calls);
    expect(await db`select 1 from messages where sender = 'customer'`).toHaveLength(0);
  });
});

describe('10 conversations at the same time on one key', () => {
  it('all are booked once, no window has more than 28 calls, and the slowest answer is reported', async () => {
    await makeApp();
    const ndrs = Array.from({ length: 10 }, (_, i) => fake.addNdr(JUDGE_KEY, { brand: `Judge Brand ${i % 3}` }));
    const times: number[] = [];
    const timed = async <T>(fn: () => Promise<T>) => {
      const t = performance.now();
      const r = await fn();
      times.push(performance.now() - t);
      return r;
    };

    const finals = await Promise.all(
      ndrs.map(async (ndr) => {
        const id = (await timed(() => start({ awb: ndr.awb, tms_api_key: JUDGE_KEY }))).json().conversation_id;
        await timed(() => say(id, 'tomorrow evening'));
        return timed(() => say(id, 'yes'));
      }),
    );

    for (const f of finals) expect(f[0]).toMatch(/^Done\. Delivery is booked for/);
    for (const ndr of ndrs) expect(bookings(JUDGE_KEY, ndr.awb)).toHaveLength(1);
    expect(await db`select 1 from tms_writes`).toHaveLength(10);
    expect(fake.maxInAnyMinute(JUDGE_KEY)).toBeLessThanOrEqual(28);
    expect(fake.limitBreaks).toEqual([]);
    console.log(`10 at once: ${fake.requests.length} TMS calls, slowest answer ${Math.round(Math.max(...times))} ms`);
  }, 60_000);
});
