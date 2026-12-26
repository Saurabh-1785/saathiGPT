// Sections 9.6 and 9.7 over HTTP, with the whole app as server.ts builds it: sign-in, and every
// endpoint under "Acting". Cases S3, S8, S9 and S11 of section 15.5; S7 is in tests/flow/takeover.test.ts.
// PGlite and the fake TMS; the checks look at the fake TMS and the database, not only the answer.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from '../src/chat/templates.ts';
import { runClockFrom, useRealClock } from '../src/clock.ts';
import { loadConfig } from '../src/config.ts';
import { hashPassword } from '../src/crypto.ts';
import type { Db } from '../src/db/client.ts';
import * as q from '../src/db/queries.ts';
import { log } from '../src/log.ts';
import { buildServer, createServices } from '../src/server.ts';
import { createSessions } from '../src/session.ts';
import { FakeTms } from './fake-tms.ts';
import { testDb } from './pglite.ts';
import { jump } from './world.ts';

const OWN_KEY = 'tms_own_key';
const PASSWORD = 'a long password';
const NOBODY = '00000000-0000-4000-8000-000000000000';
const key32 = (n: number) => Buffer.alloc(32, n).toString('base64');
const ENV: Record<string, string> = {
  NODE_ENV: 'test', PUBLIC_URL: 'http://localhost:8080', DATABASE_URL: 'postgresql://test:test@localhost:5432/test',
  TMS_BASE_URL: 'https://tms.test', TMS_API_KEY: OWN_KEY, TMS_WEBHOOK_SECRET: 'w'.repeat(40),
  ENCRYPTION_KEY: key32(1), PHONE_HASH_KEY: key32(2), SESSION_SECRET: key32(3),
  EVAL_HOOKS_ENABLED: 'true', SHARED_TEST_PHONES: '9876500000', LLM_MODEL: 'fake', SYNC_ENABLED: 'false',
};

let db: Db;
let fake: FakeTms;
let app: ReturnType<typeof buildServer>;
let services: ReturnType<typeof createServices>;
let passwordHash: string;
type Who = { cookie: string; id: string };
let asha: Who;
let ravi: Who;
let boss: Who;
let judge: Who;

async function makeApp(env: Record<string, string> = {}) {
  services = createServices({ config: loadConfig({ ...ENV, ...env }), db, tmsFetch: fake.fetch, instanceId: 'ops' });
  app = buildServer(services);
  await services.demo.ready();
}

const login = (email: string, password = PASSWORD, ip = '10.0.0.1') =>
  app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password }, remoteAddress: ip });

async function signedIn(name: string, role: 'admin' | 'agent' = 'agent', phoneAccess = true): Promise<Who> {
  const email = `${name.toLowerCase()}@x.test`;
  const id = await q.saveOpsUser(db, { email, name, passwordHash, role, phoneAccess });
  // The same cookie a login gives; the login itself is tested below.
  return { id, cookie: `ops_session=${createSessions(ENV.SESSION_SECRET!).sign({ id, role })}` };
}

const call = (who: Who, method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) =>
  app.inject({ method, url: `/api/ops${url}`, headers: { cookie: who.cookie, 'x-requested-with': 'ops' }, ...(payload ? { payload } : {}) });

beforeEach(async () => {
  // Wednesday.
  runClockFrom('2026-12-23T10:00:00+05:30');
  db = await testDb();
  fake = new FakeTms();
  fake.addTenant(OWN_KEY);
  passwordHash ??= await hashPassword(PASSWORD);
  await makeApp();
  asha = await signedIn('Asha');
  ravi = await signedIn('Ravi');
  boss = await signedIn('Meera', 'admin');
  judge = await signedIn('Judge', 'agent', false);
});
afterEach(async () => {
  expect(fake.limitBreaks).toEqual([]);
  vi.restoreAllMocks();
  services.stop();
  await app.close();
  useRealClock();
});

// A chat of our own tenant, as /demo makes it. Its shipment is in Mumbai.
async function chat() {
  const res = await app.inject({ method: 'POST', url: '/api/demo/conversations', payload: { reason_code: 'CUSTOMER_NOT_REACHABLE', language: 'en', customer_name: 'Kavya Ram' } });
  const { awb, chat_url, console_url } = res.json() as Record<string, string>;
  const id = console_url!.split('/').at(-1)!;
  const [s] = await db<{ shipment_id: string }>`select shipment_id from conversations where id = ${id}`;
  // The fake TMS names every sandbox customer the same.
  await db`update shipments set customer_name = 'Kavya Ram' where id = ${s!.shipment_id}`;
  let n = 0;
  return {
    id, awb: awb!, shipmentId: s!.shipment_id, token: chat_url!.split('/').at(-1)!,
    say: (text: string) => app.inject({ method: 'POST', url: `/api/chat/${chat_url!.split('/').at(-1)}/messages`, payload: { text, client_msg_id: `c-${++n}` } }),
    tms: () => fake.shipment(OWN_KEY, awb!)!,
    row: async () => (await db<Record<string, any>>`select state, mode, assigned_to, close_reason, outcome, next_action from conversations where id = ${id}`)[0]!,
    texts: async () => (await db<{ sender: string; body: string }>`select sender, body from messages where conversation_id = ${id} order by seq`),
  };
}
async function held(who: Who = asha) {
  const c = await chat();
  expect((await call(who, 'POST', `/conversations/${c.id}/takeover`)).statusCode).toBe(200);
  return c;
}
type C = Awaited<ReturnType<typeof chat>>;
const act = (who: Who, c: C, body: object) => call(who, 'POST', `/conversations/${c.id}/actions`, body);
const code = (res: { json: () => any }) => res.json().error?.code;
const booked = (c: C) => c.tms().timeline.filter((e) => e.event === 'REATTEMPT_SCHEDULED');
const eventsOf = (shipmentId: string, type: string) =>
  db<{ actor: string; ops_user_id: string | null; data: Record<string, unknown> }>`
    select actor, ops_user_id, data from shipment_events where shipment_id = ${shipmentId} and type = ${type} order by id`;
const fri = { kind: 'reattempt', date: '2026-12-25', slot: 'morning' };

describe('sign-in (section 9.6)', () => {
  it('answers name and role with an HttpOnly, Secure, SameSite=Lax cookie for 12 hours; me and logout work', async () => {
    const res = await login('  Asha@x.test ');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ name: 'Asha', role: 'agent' });
    asha.cookie = `${res.cookies[0]!.name}=${res.cookies[0]!.value}`;
    expect(res.cookies[0]).toMatchObject({ httpOnly: true, secure: true, sameSite: 'Lax', path: '/', maxAge: 12 * 3600 });
    expect(res.headers['set-cookie']).not.toContain('Asha');

    const me = (cookie?: string) => app.inject({ method: 'GET', url: '/api/auth/me', headers: cookie ? { cookie } : {} });
    expect((await me(asha.cookie)).json()).toEqual({ name: 'Asha', role: 'agent' });
    expect((await me()).statusCode).toBe(401);
    const out = await app.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie: asha.cookie } });
    expect(out.statusCode).toBe(204);
    expect(out.cookies[0]).toMatchObject({ name: asha.cookie.split('=')[0], value: '' });
  });

  it('a wrong password and an unknown email give the same 401', async () => {
    const wrong = await login('asha@x.test', 'not the password');
    const unknown = await login('nobody@x.test');
    expect(wrong.statusCode).toBe(401);
    expect(code(wrong)).toBe('not_signed_in');
    expect(unknown.json()).toEqual(wrong.json());
    expect(wrong.cookies).toEqual([]);
    expect((await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'asha@x.test' } })).statusCode).toBe(400);
  });

  it('the 11th try in 15 minutes from one IP is 429; another IP still works', async () => {
    for (let i = 0; i < 10; i++) expect((await login('asha@x.test', 'wrong', '10.9.9.9')).statusCode).toBe(401);
    const over = await login('asha@x.test', PASSWORD, '10.9.9.9');
    expect(over.statusCode).toBe(429);
    expect(code(over)).toBe('too_many_requests');
    expect(over.headers['retry-after']).toBeDefined();
    expect((await login('asha@x.test', PASSWORD, '10.9.9.8')).statusCode).toBe(200);
  }, 30_000);
});

describe('S11: every change needs the cookie and the X-Requested-With header', () => {
  const changes: ['GET' | 'POST' | 'PUT', string][] = [
    ['POST', '/shipments/SHIP/start'], ['POST', '/conversations/CONV/takeover'], ['POST', '/conversations/CONV/release'],
    ['POST', '/conversations/CONV/messages'], ['POST', '/conversations/CONV/actions'], ['POST', '/conversations/CONV/close'],
    ['POST', '/conversations/CONV/run-timer'], ['POST', '/writes/SHIP/settle'], ['GET', '/shipments/SHIP/phone'],
    ['PUT', '/brands/wakefit'], ['PUT', '/settings/tms-change-policy'],
  ];

  it('no cookie or a forged one is 401, no header is 403, and nothing changes', async () => {
    const c = await chat();
    const before = await db`select count(*)::int as n from shipment_events`;
    const forged = `${boss.cookie.slice(0, -4)}AAAA`;
    for (const [method, path] of changes) {
      const url = `/api/ops${path.replace('SHIP', c.shipmentId).replace('CONV', c.id)}`;
      const payload = method === 'GET' ? {} : { payload: {} };
      for (const headers of [{ 'x-requested-with': 'ops' }, { 'x-requested-with': 'ops', cookie: forged }]) {
        const res = await app.inject({ method, url, headers, ...payload });
        expect([path, res.statusCode, code(res)]).toEqual([path, 401, 'not_signed_in']);
      }
      for (const headers of [{ cookie: boss.cookie }, { cookie: boss.cookie, 'x-requested-with': 'XMLHttpRequest' }]) {
        const res = await app.inject({ method, url, headers, ...payload });
        expect([path, res.statusCode, code(res)]).toEqual([path, 403, 'not_allowed']);
      }
    }
    expect(await db`select count(*)::int as n from shipment_events`).toEqual(before);
    expect(await c.row()).toMatchObject({ mode: 'agent', state: 'opening_sent' });
  });

  it('a cookie older than 12 hours is 401', async () => {
    const c = await chat();
    jump(12 * 3600_000 + 1000);
    expect((await call(asha, 'POST', `/conversations/${c.id}/takeover`)).statusCode).toBe(401);
  });
});

describe('takeover and release', () => {
  it('S8: two agents at the same moment: one succeeds, the other gets 409 with the name', async () => {
    const c = await chat();
    const [a, b] = await Promise.all([asha, ravi].map((who) => call(who, 'POST', `/conversations/${c.id}/takeover`)));
    expect([a!.statusCode, b!.statusCode].sort()).toEqual([200, 409]);
    const [won, lost, winner] = a!.statusCode === 200 ? [a!, b!, { name: 'Asha', id: asha.id }] : [b!, a!, { name: 'Ravi', id: ravi.id }];
    expect(won.json()).toEqual({ mode: 'human' });
    expect(code(lost)).toBe('already_taken');
    expect(lost.json().error.message).toContain(winner.name);
    expect((await c.row()).assigned_to).toBe(winner.id);
    expect(await eventsOf(c.shipmentId, 'human_took_over')).toHaveLength(1);
  });

  it('release: 403 for another agent, 200 for an admin; an unknown id is 404', async () => {
    const c = await held();
    expect((await call(ravi, 'POST', `/conversations/${c.id}/release`)).statusCode).toBe(403);
    const res = await call(boss, 'POST', `/conversations/${c.id}/release`);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ mode: 'agent', state: 'collecting' });
    expect(code(await call(asha, 'POST', `/conversations/${c.id}/release`))).toBe('wrong_state');
    for (const id of [NOBODY, 'x']) expect((await call(asha, 'POST', `/conversations/${id}/takeover`)).statusCode).toBe(404);
  });

  it('the chat page shows the team at its next check, with no new message, and a customer message stays unanswered', async () => {
    const c = await chat();
    const check = async () => (await app.inject({ method: 'GET', url: `/api/chat/${c.token}/messages?after=1` })).json();
    expect(await check()).toEqual({ messages: [], last_seq: 1, writer: 'bot' });
    await call(asha, 'POST', `/conversations/${c.id}/takeover`);
    expect(await check()).toEqual({ messages: [], last_seq: 1, writer: 'team' });
    const said = await c.say('tomorrow morning');
    expect(said.statusCode).toBe(200);
    expect(said.json().messages).toEqual([]);
    expect((await c.texts()).at(-1)).toEqual({ sender: 'customer', body: 'tomorrow morning' });
    await call(asha, 'POST', `/conversations/${c.id}/release`);
    expect((await check()).writer).toBe('bot');
  });
});

describe('messages typed by a person', () => {
  it('saves the text, the customer sees it from "team", and the timeline names the user', async () => {
    const c = await held();
    const res = await call(asha, 'POST', `/conversations/${c.id}/messages`, { text: '  Hello Kavya, this is Asha. Which day suits you?  ' });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toEqual({ seq: 2 });
    const page = (await app.inject({ method: 'GET', url: `/api/chat/${c.token}/messages?after=1` })).json();
    expect(page.messages).toMatchObject([{ seq: 2, from: 'team', text: 'Hello Kavya, this is Asha. Which day suits you?' }]);
    expect(await eventsOf(c.shipmentId, 'message_sent')).toMatchObject([{ actor: 'agent' }, { actor: 'human', ops_user_id: asha.id }]);
    const [m] = await db<{ body_masked: string }>`select body_masked from messages where conversation_id = ${c.id} and seq = 2`;
    expect(m!.body_masked).not.toContain('Kavya');
  });

  it('S9: "I will give you 10% off" is 422 blocked_text and nothing is saved', async () => {
    const c = await held();
    for (const text of ['I will give you 10% off', 'I can give 10 percent off', 'We will give your money back', 'पैसे वापस मिल जाएंगे', 'no delivery charge for you', 'paise wapas ho jayenge', 'உங்களுக்கு தள்ளுபடி', 'Tell me the OTP you got', 'ReFuNd tomorrow']) {
      const res = await call(asha, 'POST', `/conversations/${c.id}/messages`, { text });
      expect([text, res.statusCode, code(res)]).toEqual([text, 422, 'blocked_text']);
    }
    expect(await c.texts()).toHaveLength(1);
  });

  it('the approved reply.money text may be sent, in each language, but not with a promise added', async () => {
    const c = await held();
    for (const lang of ['en', 'hinglish', 'hi', 'ta'] as const) {
      expect((await call(asha, 'POST', `/conversations/${c.id}/messages`, { text: render('reply.money', lang) })).statusCode).toBe(201);
    }
    expect((await call(asha, 'POST', `/conversations/${c.id}/messages`, { text: `${render('reply.money', 'en')} But I will refund you.` })).statusCode).toBe(422);
  });

  it('409 in bot mode, 403 when another person holds the chat, 400 for an empty or too long text', async () => {
    const c = await chat();
    const send = (who: Who, text: string) => call(who, 'POST', `/conversations/${c.id}/messages`, { text });
    expect(code(await send(asha, 'Hello'))).toBe('wrong_state');
    await call(asha, 'POST', `/conversations/${c.id}/takeover`);
    const other = await send(ravi, 'Hello');
    expect([other.statusCode, code(other)]).toEqual([403, 'not_allowed']);
    expect((await send(asha, '   ')).statusCode).toBe(400);
    expect((await send(asha, 'x'.repeat(2001))).statusCode).toBe(400);
    expect(await c.texts()).toHaveLength(1);
  });
});

describe('actions', () => {
  it('re-attempt, address, prepaid and RTO each make one confirmed write in the TMS', async () => {
    const c = await held();
    const address = await act(asha, c, { kind: 'address', line1: 'B-17, Hill Road', landmark: 'SBI ATM', pincode: '400050' });
    expect(address.statusCode).toBe(200);
    expect(Object.keys(address.json()).sort()).toEqual(['status', 'write_ids']);
    // The city is the NDR's, never typed.
    expect(c.tms().address).toEqual({ line1: 'B-17, Hill Road', landmark: 'SBI ATM', city: 'Mumbai', pincode: '400050' });
    expect((await act(asha, c, { kind: 'prepaid' })).json().status).toBe('confirmed');
    expect(c.tms().payment_mode).toBe('PREPAID_PENDING');
    expect((await act(asha, c, fri)).json().status).toBe('confirmed');
    expect(c.tms().next_attempt).toEqual({ date: '2026-12-25', slot: 'morning' });
    expect((await act(asha, c, { kind: 'rto', reason: 'Customer does not want it', replace: true })).json().status).toBe('confirmed');
    expect(c.tms().status).toBe('RTO_CONFIRMED');

    const rows = await db<{ id: string; status: string }>`select id, status from tms_writes order by created_at`;
    expect(rows.map((r) => r.status)).toEqual(Array(4).fill('confirmed'));
    const keys = fake.requests.filter((r) => r.method === 'POST' && r.idem).map((r) => r.idem);
    expect(keys).toEqual(rows.map((r) => r.id));
    expect(await c.row()).toMatchObject({ state: 'resolved', outcome: 'rto', mode: 'human' });
    // The bot stayed silent.
    expect(await c.texts()).toHaveLength(1);
  });

  it('needs human mode, held by this user', async () => {
    const c = await chat();
    expect(code(await act(asha, c, fri))).toBe('wrong_state');
    await call(asha, 'POST', `/conversations/${c.id}/takeover`);
    const other = await act(ravi, c, fri);
    expect([other.statusCode, code(other)]).toEqual([403, 'not_allowed']);
    expect(fake.writesTo('reattempt')).toEqual([]);
  });

  it('the bot\'s date rules: no Sunday, no past day, today to +3, no closed slot, and the TMS is never asked', async () => {
    const c = await held();
    const bad = (body: object) => act(asha, c, { ...fri, ...body });
    // Wednesday 23 December, 10:00 IST: this morning's slot closed at 09:00.
    for (const [date, slot] of [['2026-12-27', 'morning'], ['2026-12-22', 'morning'], ['2026-12-28', 'morning'], ['2026-12-23', 'morning'], ['2026-02-31', 'morning']]) {
      const res = await bad({ date, slot });
      expect([date, res.statusCode, code(res)]).toEqual([date, 422, 'invalid_date']);
    }
    // On Thursday, Sunday is inside the four days and still refused.
    jump(24 * 3600_000);
    asha = await signedIn('Asha');
    expect(code(await bad({ date: '2026-12-27' }))).toBe('invalid_date');
    for (const body of [{ slot: 'night' }, { date: '25/12/2026' }, { date: 5 }, { discount: 10 }]) expect((await bad(body)).statusCode).toBe(400);
    expect(await db`select id from tms_writes`).toEqual([]);
    expect(fake.writesTo('reattempt')).toEqual([]);
  });

  it('the bot\'s pincode rules: 6 digits, the NDR\'s city, and served by the TMS', async () => {
    const c = await held();
    fake.unservedPincodes.add('400099');
    const address = (pincode: string) => act(asha, c, { kind: 'address', line1: 'B-17, Hill Road', pincode });
    for (const pin of ['40005', '040005', '110016', '400099']) {
      const res = await address(pin);
      expect([pin, res.statusCode, code(res)]).toEqual([pin, 422, 'invalid_pincode']);
    }
    expect(fake.writesTo('address')).toEqual([]);
    // No landmark is fine for a person who asked.
    expect((await address('400050')).statusCode).toBe(200);
  });

  it('replacing a booking needs "replace": true; the same booking again makes no write', async () => {
    const c = await chat();
    await c.say('tomorrow evening');
    await c.say('yes');
    expect(c.tms().next_attempt).toEqual({ date: '2026-12-24', slot: 'evening' });
    await call(asha, 'POST', `/conversations/${c.id}/takeover`);

    for (const body of [fri, { ...fri, replace: false }, { kind: 'rto', reason: 'Customer does not want it' }]) {
      const res = await act(asha, c, body);
      expect([res.statusCode, code(res)]).toEqual([409, 'wrong_state']);
      expect(res.json().error.message).toContain('"replace": true');
    }
    expect(c.tms().next_attempt).toEqual({ date: '2026-12-24', slot: 'evening' });
    expect(fake.writesTo('reattempt')).toHaveLength(1);

    const same = await act(asha, c, { kind: 'reattempt', date: '2026-12-24', slot: 'evening' });
    expect(same.json().status).toBe('confirmed');
    expect(same.json().write_ids).toHaveLength(1);
    expect(fake.writesTo('reattempt')).toHaveLength(1);

    // An address change keeps the booking, so it needs no replace.
    expect((await act(asha, c, { kind: 'address', line1: 'B-17, Hill Road', pincode: '400050' })).statusCode).toBe(200);
    expect((await act(asha, c, { ...fri, replace: true })).json().status).toBe('confirmed');
    expect(c.tms().next_attempt).toEqual({ date: '2026-12-25', slot: 'morning' });
    expect(booked(c)).toHaveLength(2);
  });

  it('prepaid only when the brand allows it; the RTO reason is one of the three the bot sends', async () => {
    const c = await held();
    await db`update brands set allowed_actions = '{reattempt,address,rto}'`;
    expect(code(await act(asha, c, { kind: 'prepaid' }))).toBe('wrong_state');
    expect((await act(asha, c, { kind: 'rto', reason: 'Call Kavya on 9812345678' })).statusCode).toBe(400);
    expect((await act(asha, c, { kind: 'opt_out' })).statusCode).toBe(400);
    expect(await db`select id from tms_writes`).toEqual([]);
  });
});

describe('S3: after an opt-out', () => {
  it('every ops message and write is 409 opted_out, no message goes out and nothing reaches the TMS', async () => {
    const c = await held();
    expect((await c.say('STOP')).json().messages).toHaveLength(1);
    jump(61 * 60_000);
    await services.background();
    const texts = await c.texts();
    const calls = fake.requests.length;

    const tries: [string, object | undefined][] = [
      ['messages', { text: 'Hello again' }], ['messages', { text: '10% off' }],
      ['actions', fri], ['actions', { ...fri, date: '2026-12-27' }], ['actions', { ...fri, replace: true }],
      ['actions', { kind: 'address', line1: 'B-17, Hill Road', pincode: '400050' }], ['actions', { kind: 'prepaid' }],
      ['actions', { kind: 'rto', reason: 'Customer does not want it' }], ['takeover', undefined], ['close', { note: 'done' }],
    ];
    for (const [path, body] of tries) {
      const res = await call(asha, 'POST', `/conversations/${c.id}/${path}`, body);
      expect([path, body, res.statusCode, code(res)]).toEqual([path, body, 409, 'opted_out']);
    }
    expect((await call(asha, 'POST', `/shipments/${c.shipmentId}/start`)).statusCode).toBe(409);
    expect((await call(asha, 'POST', `/conversations/${c.id}/run-timer`)).statusCode).toBe(409);

    expect(await c.texts()).toEqual(texts);
    expect(fake.requests.length).toBe(calls);
    expect((await db<{ kind: string }>`select kind from tms_writes`).map((r) => r.kind)).toEqual(['opt_out']);
    expect(booked(c)).toEqual([]);
  });

  it('an opt-out on another chat of the same phone counts too', async () => {
    const c = await held();
    await db`insert into opt_outs (tenant_id, phone_hash) select tenant_id, phone_hash from shipments where id = ${c.shipmentId}`;
    expect(code(await call(asha, 'POST', `/conversations/${c.id}/messages`, { text: 'Hello' }))).toBe('opted_out');
    expect(code(await act(asha, c, fri))).toBe('opted_out');
    expect(await c.texts()).toHaveLength(1);
    expect(fake.writesTo('reattempt')).toEqual([]);
  });
});

describe('start, close and run-timer', () => {
  // Saved, but its brand is not a pilot brand, so nobody contacted it.
  async function waiting(o: { phone?: string } = {}) {
    const ndr = fake.addNdr(OWN_KEY, { brand: 'Zen Home', language: 'en', ...o });
    await app.inject({ method: 'POST', url: `/api/webhooks/tms/${ENV.TMS_WEBHOOK_SECRET}`, payload: { data: { awb: ndr.awb } } });
    await services.sync.whenIdle();
    const [s] = await db<{ id: string }>`select id from shipments where awb = ${ndr.awb}`;
    return { awb: ndr.awb, shipmentId: s!.id };
  }
  const start = (id: string) => call(asha, 'POST', `/shipments/${id}/start`);

  it('start: 201 and the opening message, once, even with two clicks at the same moment', async () => {
    const s = await waiting();
    const answers = await Promise.all([start(s.shipmentId), start(s.shipmentId)]);
    expect(answers.map((r) => r.statusCode).sort()).toEqual([201, 409]);
    expect(code(answers.find((r) => r.statusCode === 409)!)).toBe('wrong_state');
    const { conversation_id } = answers.find((r) => r.statusCode === 201)!.json();
    const rows = await db<{ sender: string }>`select sender from messages where conversation_id = ${conversation_id}`;
    expect(rows).toEqual([{ sender: 'agent' }]);
    expect((await start(NOBODY)).statusCode).toBe(404);
  });

  it('start: an opted-out phone is 409 opted_out, and an NDR the TMS closed meanwhile is 409; no chat is made', async () => {
    const out = await waiting();
    await db`insert into opt_outs (tenant_id, phone_hash) select tenant_id, phone_hash from shipments where id = ${out.shipmentId}`;
    expect(code(await start(out.shipmentId))).toBe('opted_out');
    const closed = await waiting();
    fake.closeNdr(OWN_KEY, closed.awb);
    expect(code(await start(closed.shipmentId))).toBe('wrong_state');
    expect(await db`select id from conversations`).toEqual([]);
  });

  it('close: needs a note, frees the chat, saves ops_closed; a running write is 409', async () => {
    const c = await held();
    const close = (who: Who, note?: string) => call(who, 'POST', `/conversations/${c.id}/close`, { note });
    expect((await close(asha)).statusCode).toBe(400);
    expect((await close(ravi, 'mine')).statusCode).toBe(403);
    await db`insert into proposals (conversation_id, actions, confirm_text, origin, status) values (${c.id}, '[]', 'x', 'human', 'accepted')`;
    await db`insert into tms_writes (tenant_id, shipment_id, conversation_id, proposal_id, kind, body, body_hash, status, attempts)
      select c.tenant_id, c.shipment_id, c.id, p.id, 'reattempt', '{}', 'h', 'unknown', 1 from conversations c join proposals p on p.conversation_id = c.id`;
    expect(code(await close(asha, 'done'))).toBe('write_in_progress');
    await db`update tms_writes set status = 'rejected'`;

    const res = await close(asha, 'Spoke to Kavya on 9812345678');
    expect(res.statusCode).toBe(200);
    expect(await c.row()).toMatchObject({ state: 'closed', close_reason: 'ops_closed', mode: 'agent', assigned_to: null, next_action: null });
    const [event] = await eventsOf(c.shipmentId, 'conversation_closed');
    expect(event).toMatchObject({ actor: 'human', ops_user_id: asha.id, data: { reason: 'ops_closed' } });
    expect(JSON.stringify(event!.data)).not.toMatch(/9812345678|Kavya/);
    expect(await c.texts()).toHaveLength(1);
    expect(code(await close(asha, 'again'))).toBe('wrong_state');
    // The bot has the chat again: a real request is answered.
    expect((await c.say('deliver tomorrow morning')).json().messages).toHaveLength(1);
  });

  it('run-timer: the reminder, then the hand-off, then 409; 404 when the demo tools are off', async () => {
    const c = await chat();
    const run = () => call(judge, 'POST', `/conversations/${c.id}/run-timer`);
    expect((await run()).json()).toEqual({ action: 'remind' });
    expect(await c.texts()).toHaveLength(2);
    expect((await run()).json()).toEqual({ action: 'handoff' });
    expect(await c.row()).toMatchObject({ state: 'needs_human' });
    expect(code(await run())).toBe('wrong_state');
    expect(await c.texts()).toHaveLength(2);
    services.stop();
    await app.close();
    await makeApp({ DEMO_TOOLS_ENABLED: 'false' });
    expect((await run()).statusCode).toBe(404);
  });
});

describe('settling a write the app could not confirm', () => {
  async function unclear(kind = 'reattempt', body: object = { date: '2026-12-24', slot: 'evening' }) {
    const c = await chat();
    await db`insert into proposals (conversation_id, actions, confirm_text, origin, status) values (${c.id}, '[]', 'x', 'agent', 'accepted')`;
    const [row] = await db<{ id: string }>`
      insert into tms_writes (tenant_id, shipment_id, conversation_id, proposal_id, kind, body, body_hash, status, attempts)
      select c.tenant_id, c.shipment_id, c.id, p.id, ${kind}, ${JSON.stringify(body)}::text::jsonb, 'h', 'needs_human', 6
      from conversations c join proposals p on p.conversation_id = c.id where c.id = ${c.id} returning id`;
    await db`update conversations set state = 'needs_human', handoff_reason = 'write_failed' where id = ${c.id}`;
    return { c, writeId: row!.id };
  }
  const settle = (id: string, body: object) => call(asha, 'POST', `/writes/${id}/settle`, body);
  const status = async (id: string) => (await db`select status, confirmed_by from tms_writes where id = ${id}`)[0];

  it('"it is in the TMS": confirmed by a person, the booking and the outcome are saved, nothing is sent', async () => {
    const { c, writeId } = await unclear();
    const calls = fake.requests.length;
    const res = await settle(writeId, { in_tms: true, note: 'Kavya, 9812345678: seen in the panel' });
    expect(res.statusCode).toBe(200);
    expect(await status(writeId)).toEqual({ status: 'confirmed', confirmed_by: 'human' });
    const [s] = await db`select booked_date::text as d, booked_slot from shipments where id = ${c.shipmentId}`;
    expect(s).toEqual({ d: '2026-12-24', booked_slot: 'evening' });
    expect(await c.row()).toMatchObject({ outcome: 'reattempt', state: 'needs_human' });
    const settled = await eventsOf(c.shipmentId, 'tms_write_confirmed');
    expect(settled).toMatchObject([{ actor: 'human', ops_user_id: asha.id }]);
    expect(JSON.stringify(settled[0]!.data)).not.toMatch(/9812345678|Kavya/);
    expect(fake.requests.length).toBe(calls);
    expect(await c.texts()).toHaveLength(1);
    expect(code(await settle(writeId, { in_tms: false, note: 'x' }))).toBe('wrong_state');
    await call(asha, 'POST', `/conversations/${c.id}/takeover`);
    expect((await call(asha, 'POST', `/conversations/${c.id}/release`)).json().state).toBe('resolved');
  });

  it('"it is not in the TMS": rejected, and only then a person may send a new write with a new key', async () => {
    const { c, writeId } = await unclear();
    await call(asha, 'POST', `/conversations/${c.id}/takeover`);
    expect(code(await act(asha, c, fri))).toBe('write_in_progress');
    expect((await settle(writeId, { in_tms: false, note: 'Not there' })).statusCode).toBe(200);
    expect(await status(writeId)).toEqual({ status: 'rejected', confirmed_by: null });
    const res = await act(asha, c, fri);
    expect(res.json().status).toBe('confirmed');
    expect(res.json().write_ids).not.toContain(writeId);
    expect(booked(c)).toHaveLength(1);
  });

  it('needs a note and a boolean; an unknown write is 404', async () => {
    const { writeId } = await unclear();
    expect((await settle(writeId, { in_tms: true })).statusCode).toBe(400);
    expect((await settle(writeId, { in_tms: 'yes', note: 'x' })).statusCode).toBe(400);
    expect((await settle(NOBODY, { in_tms: true, note: 'x' })).statusCode).toBe(404);
    expect(await status(writeId)).toMatchObject({ status: 'needs_human' });
  });
});

describe('phone and settings: what the judges\' account may not do', () => {
  const BRAND = { auto_contact: true, tone: 'formal', allowed_actions: ['reattempt', 'address'], languages: ['en', 'hi'], remind_after_min: 30, handoff_after_min: 45 };
  const POLICY = { second_reattempt: 'human', rto_after_reattempt: 'auto', reattempt_after_rto: 'human', second_address: 'auto' };

  it('the full phone: an agent gets it with a phone_viewed event, the demo account gets 403, and it is never logged', async () => {
    const lines: string[] = [];
    for (const level of ['info', 'warn', 'error'] as const) vi.spyOn(log, level).mockImplementation((e, f) => void lines.push(JSON.stringify([e, f])));
    const c = await chat();
    const phone = fake.requests.length && /^90000\d{5}$/;
    const denied = await call(judge, 'GET', `/shipments/${c.shipmentId}/phone`);
    expect([denied.statusCode, code(denied)]).toEqual([403, 'not_allowed']);
    expect(denied.body).not.toMatch(/90000\d{5}/);
    expect(await eventsOf(c.shipmentId, 'phone_viewed')).toEqual([]);

    const res = await call(asha, 'GET', `/shipments/${c.shipmentId}/phone`);
    expect(res.statusCode).toBe(200);
    expect(res.json().phone).toMatch(phone as RegExp);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(await eventsOf(c.shipmentId, 'phone_viewed')).toMatchObject([{ actor: 'human', ops_user_id: asha.id }]);
    const [s] = await db<{ phone_enc: string }>`select phone_enc from shipments where id = ${c.shipmentId}`;
    expect(s!.phone_enc).not.toContain(res.json().phone);
    expect(lines.join('\n')).not.toContain(res.json().phone);
    expect(JSON.stringify(await eventsOf(c.shipmentId, 'phone_viewed'))).not.toContain(res.json().phone);
  });

  it('a shipment saved before phones were kept: read from the TMS once, then saved encrypted', async () => {
    const c = await chat();
    await db`update shipments set phone_enc = null`;
    const reads = () => fake.requests.filter((r) => r.path.startsWith('/v1/ndr?awb=')).length;
    const before = reads();
    const first = (await call(asha, 'GET', `/shipments/${c.shipmentId}/phone`)).json();
    expect(first.phone).toMatch(/^90000\d{5}$/);
    expect((await call(asha, 'GET', `/shipments/${c.shipmentId}/phone`)).json()).toEqual(first);
    expect(reads()).toBe(before + 1);
  });

  it('settings are for admins: agents and the demo account get 403 and nothing changes', async () => {
    await chat();
    for (const who of [judge, asha]) {
      for (const [url, body] of [['/brands/wakefit', BRAND], ['/settings/tms-change-policy', POLICY]] as const) {
        const res = await call(who, 'PUT', url, body);
        expect([url, res.statusCode, code(res)]).toEqual([url, 403, 'not_allowed']);
      }
    }
    expect((await db`select tone from brands where key = 'wakefit'`)[0]).toEqual({ tone: 'friendly' });
    expect(await q.getSetting(db, 'tms_change_policy')).toBeUndefined();
  });

  it('an admin saves them; a bad or unknown field is 400, so no setting can ever allow a refund', async () => {
    await chat();
    const put = (body: object, key = 'wakefit') => call(boss, 'PUT', `/brands/${key}`, body);
    expect((await put(BRAND)).statusCode).toBe(200);
    expect((await db`select auto_contact, tone, allowed_actions, languages, remind_after_min, handoff_after_min from brands where key = 'wakefit'`)[0]).toEqual(BRAND);
    const { tone: _tone, ...missing } = BRAND;
    for (const bad of [missing, { ...BRAND, refunds: true }, { ...BRAND, languages: ['hi'] }, { ...BRAND, remind_after_min: 0 }, { ...BRAND, allowed_actions: ['refund'] }]) {
      expect((await put(bad)).statusCode).toBe(400);
    }
    expect((await put(BRAND, 'nobody')).statusCode).toBe(404);

    const policy = (body: object) => call(boss, 'PUT', '/settings/tms-change-policy', body);
    expect((await policy(POLICY)).statusCode).toBe(200);
    expect(await q.getSetting(db, 'tms_change_policy')).toEqual(POLICY);
    expect((await policy({ ...POLICY, second_address: 'recent' })).statusCode).toBe(400);
    expect((await policy({ second_address: 'auto' })).statusCode).toBe(400);
  });

  it('everything else works for the demo account: takeover, message, booking, close', async () => {
    const c = await held(judge);
    expect((await call(judge, 'POST', `/conversations/${c.id}/messages`, { text: 'Hello from the team' })).statusCode).toBe(201);
    expect((await act(judge, c, fri)).json().status).toBe('confirmed');
    expect((await call(judge, 'POST', `/conversations/${c.id}/release`)).statusCode).toBe(200);
    expect((await call(judge, 'POST', `/conversations/${c.id}/close`, { note: 'Done' })).statusCode).toBe(200);
    expect(booked(c)).toHaveLength(1);
  });
});
