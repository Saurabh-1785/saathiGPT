// Section 9.7, "Reading": the version, the list with every filter, one chat, the timeline and the brands.
// The whole app as server.ts builds it, over PGlite and the fake TMS.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LANGS, render } from '../src/chat/templates.ts';
import { now, runClockFrom, useRealClock } from '../src/clock.ts';
import { loadConfig } from '../src/config.ts';
import type { Db } from '../src/db/client.ts';
import * as q from '../src/db/queries.ts';
import { blockedOpsText } from '../src/rules/outgoing.ts';
import { buildServer, createServices } from '../src/server.ts';
import { createSessions } from '../src/session.ts';
import { FakeTms } from './fake-tms.ts';
import { testDb } from './pglite.ts';
import { jump } from './world.ts';

const OWN_KEY = 'tms_own_key';
const NOBODY = '00000000-0000-4000-8000-000000000000';
const key32 = (n: number) => Buffer.alloc(32, n).toString('base64');
const ENV: Record<string, string> = {
  NODE_ENV: 'test', PUBLIC_URL: 'http://localhost:8080', DATABASE_URL: 'postgresql://test:test@localhost:5432/test',
  TMS_BASE_URL: 'https://tms.test', TMS_API_KEY: OWN_KEY, TMS_WEBHOOK_SECRET: 'w'.repeat(40),
  ENCRYPTION_KEY: key32(1), PHONE_HASH_KEY: key32(2), SESSION_SECRET: key32(3),
  EVAL_HOOKS_ENABLED: 'true', SHARED_TEST_PHONES: '9876500000', LLM_MODEL: 'off', SYNC_ENABLED: 'false',
};

type Who = { cookie: string; id: string };
let db: Db;
let queries: number;
let fake: FakeTms;
let app: ReturnType<typeof buildServer>;
let services: ReturnType<typeof createServices>;
let asha: Who;
let ravi: Who;
let judge: Who;

// Counts every statement the app sends.
function counted(inner: Db): Db {
  const tag = (strings: TemplateStringsArray, ...values: any[]) => {
    queries++;
    return inner(strings, ...values);
  };
  return Object.assign(tag, { begin: inner.begin, unsafe: inner.unsafe, end: inner.end }) as Db;
}

async function signedIn(name: string, role: 'admin' | 'agent' = 'agent', phoneAccess = true): Promise<Who> {
  const id = await q.saveOpsUser(db, { email: `${name.toLowerCase()}@x.test`, name, passwordHash: 'x', role, phoneAccess });
  return { id, cookie: `ops_session=${createSessions(ENV.SESSION_SECRET!).sign({ id, role })}` };
}
const get = async (url: string, who: Who = asha) => {
  const res = await app.inject({ method: 'GET', url: `/api/ops${url}`, headers: { cookie: who.cookie } });
  return { status: res.statusCode, body: res.json() as any, text: res.body };
};
const post = async (who: Who, url: string, payload?: object) => {
  const res = await app.inject({ method: 'POST', url: `/api/ops${url}`, headers: { cookie: who.cookie, 'x-requested-with': 'ops' }, ...(payload ? { payload } : {}) });
  return { status: res.statusCode, body: res.json() as any };
};

async function makeApp(env: Record<string, string> = {}) {
  services = createServices({ config: loadConfig({ ...ENV, ...env }), db: counted(db), tmsFetch: fake.fetch, instanceId: 'ops' });
  app = buildServer(services);
  await services.demo.ready();
}

beforeEach(async () => {
  // Wednesday.
  runClockFrom('2026-12-23T10:00:00+05:30');
  queries = 0;
  db = await testDb();
  fake = new FakeTms();
  fake.addTenant(OWN_KEY);
  await makeApp();
  asha = await signedIn('Asha');
  ravi = await signedIn('Ravi');
  judge = await signedIn('Judge', 'agent', false);
});
afterEach(async () => {
  expect(fake.limitBreaks).toEqual([]);
  services.stop();
  await app.close();
  useRealClock();
});

type ChatOptions = { name?: string; reason?: string; language?: 'en' | 'hi' | 'ta'; brand?: string; source?: 'live' | 'eval' | 'demo' };
// A chat made as the sync makes it: an NDR in the fake TMS, saved, then the first message.
async function chat(o: ChatOptions = {}) {
  const ndr = fake.addNdr(OWN_KEY, { name: o.name ?? 'Kavya Ram', language: o.language ?? 'en', ...(o.reason ? { reason: o.reason } : {}), ...(o.brand ? { brand: o.brand } : {}) });
  const [tenant] = await db<{ id: string }>`select id from tenants`;
  const { open: _open, ...record } = ndr;
  const ids = await services.hooks.ingest(tenant!.id, record as any);
  const { conversationId: id } = await services.engine.startConversation({ tenantId: tenant!.id, ...ids, source: o.source ?? 'live' });
  return {
    id, awb: ndr.awb, shipmentId: ids.shipmentId,
    say: (text: string) => services.engine.handleCustomerMessage(id, text, { deadlineAt: now().getTime() + 20_000 }),
    timer: () => services.engine.onTimer(id, true),
    // Everything of this chat happened `min` minutes earlier.
    age: async (min: number) => {
      const by = `${min} minutes`;
      await db`update messages set created_at = created_at - ${by}::interval where conversation_id = ${id}`;
      await db`update conversations set last_customer_at = last_customer_at - ${by}::interval, handed_off_at = handed_off_at - ${by}::interval,
        updated_at = updated_at - ${by}::interval where id = ${id}`;
    },
  };
}
type C = Awaited<ReturnType<typeof chat>>;
const list = async (query = '', who: Who = asha) => (await get(`/conversations${query}`, who)).body;
const awbs = async (query = '', who: Who = asha): Promise<string[]> => (await list(query, who)).conversations.map((c: any) => c.awb);
const types = async (c: C) => (await get(`/shipments/${c.shipmentId}/timeline`)).body.events.map((e: any) => e.type);

describe('sign-in', () => {
  it('every reading endpoint is 401 without the cookie', async () => {
    const c = await chat();
    for (const url of ['/version', '/conversations', `/conversations/${c.id}`, `/conversations/${c.id}/pincode/400001`, `/shipments/${c.shipmentId}/timeline`, '/brands']) {
      const res = await app.inject({ method: 'GET', url: `/api/ops${url}` });
      expect([url, res.statusCode]).toEqual([url, 401]);
    }
  });
});

describe('GET /version', () => {
  it('goes up after a change, and an unchanged one is answered from memory with no query', async () => {
    const c = await chat();
    const first = (await get('/version')).body;
    expect(first).toMatchObject({ needs_human: 0, alerts: [] });
    queries = 0;
    for (let i = 0; i < 20; i++) expect((await get('/version')).body).toEqual(first);
    expect(queries).toBe(0);

    await c.say('I want to talk to a person');
    const second = (await get('/version')).body;
    expect(second.version).toBeGreaterThan(first.version);
    expect(second.needs_human).toBe(1);
    // Reading changes nothing, so two open consoles never wake each other.
    await list();
    await get(`/conversations/${c.id}`);
    await get(`/shipments/${c.shipmentId}/timeline`);
    expect((await get('/version')).body.version).toBe(second.version);
  });

  it('a chat a person holds counts until it is closed or handed back, because the bot is silent in it', async () => {
    const c = await chat();
    await post(asha, `/conversations/${c.id}/takeover`);
    expect((await get('/version')).body.needs_human).toBe(1);
    await post(asha, `/conversations/${c.id}/release`);
    expect((await get('/version')).body.needs_human).toBe(0);
  });

  it('says when the TMS refuses our key, and when no sync has worked for 30 minutes', async () => {
    const c = await chat();
    services.stop();
    await makeApp({ SYNC_ENABLED: 'true' });
    services.sync.start();
    expect((await get('/version')).body).toMatchObject({ sync: { on: true, last_success_at: null }, alerts: [] });
    jump(31 * 60_000);
    expect((await get('/version')).body.alerts).toEqual(['no_sync']);
    await services.sync.hint({});
    expect((await get('/version')).body.alerts).toEqual([]);
    expect((await get('/version')).body.sync.last_success_at).toEqual(expect.any(String));

    // The key stops working: the next write is refused with 401.
    fake.dropTenant(OWN_KEY);
    await post(asha, `/conversations/${c.id}/takeover`);
    await post(asha, `/conversations/${c.id}/actions`, { kind: 'prepaid' });
    expect((await get('/version')).body.alerts).toEqual(['tms_key_rejected']);
  });
});

describe('GET /conversations', () => {
  it('one row has exactly the fields of section 9.7, with the name shortened and the phone masked', async () => {
    const c = await chat({ name: 'Karthik Prasad', language: 'hi' });
    await c.say('mujhe kisi insaan se baat karni hai');
    const body = await list();
    expect(body).toMatchObject({ total: 1, page: 1, per_page: 50 });
    const row = body.conversations[0];
    expect(row).toMatchObject({
      id: c.id, awb: c.awb, brand: 'boAt', customer: 'Karthik P.', reason_code: 'CUSTOMER_NOT_REACHABLE',
      remark: 'Phone switched off, no answer at door', state: 'needs_human', mode: 'agent', holder: null,
      handoff_reason: 'customer_asked', outcome: null, source: 'live',
    });
    expect(row.phone).toMatch(/^90\*{6}\d\d$/);
    expect(row.last_message).toMatchObject({ from: 'bot', by: null, text: expect.any(String) });
    expect(row.waiting_since).toEqual(expect.any(String));
    expect(JSON.stringify(body)).not.toContain('Prasad');
  });

  it('the last message is cut at 80 characters, and a phone number in it is masked', async () => {
    const c = await chat();
    await post(asha, `/conversations/${c.id}/takeover`);
    await c.say(`Call 9812345678 ${'x'.repeat(200)}`);
    const { last_message } = (await list()).conversations[0];
    expect(last_message.from).toBe('customer');
    expect(last_message.text).toHaveLength(80);
    expect(last_message.text).toContain('98******78');
    await post(asha, `/conversations/${c.id}/messages`, { text: 'Hello' });
    expect((await list()).conversations[0].last_message).toMatchObject({ from: 'team', by: 'Asha', text: 'Hello' });
  });

  it.each([['Hindi', '९८१२३४५६७८'], ['Tamil', '௯௮௧௨௩௪௫௬௭௮'], ['full-width', '９８１２３４５６７８'], ['Bengali', '৯৮১২৩৪৫৬৭৮'], ['Urdu', '۹۸۱۲۳۴۵۶۷۸']])(
    'a phone number in %s digits is masked in the list, the chat and the timeline', async (_script, phone) => {
      const c = await chat();
      await c.say(`Call ${phone} please`);
      const texts = JSON.stringify([
        (await list()).conversations, (await get(`/conversations/${c.id}`)).body.messages, (await get(`/shipments/${c.shipmentId}/timeline`)).body.events,
      ]);
      expect(texts).not.toContain(phone);
      expect(texts).not.toContain('9812345678');
      expect(texts.match(/Call 98\*{6}78 please/g)!.length).toBeGreaterThanOrEqual(2);
    });

  it('longest waiting first; a chat where the team answered last waits for nobody and comes after', async () => {
    const [a, b, c, d] = [await chat(), await chat(), await chat(), await chat()];
    for (const x of [a, b, c]) await x.say('I want to talk to a person');
    await a.age(10);
    await b.age(200);
    await c.age(500);
    // c: the team has answered, so the customer waits no more. d: held, the customer wrote.
    await post(asha, `/conversations/${c.id}/takeover`);
    await post(asha, `/conversations/${c.id}/messages`, { text: 'How can I help?' });
    await post(asha, `/conversations/${d.id}/takeover`);
    await d.say('hello?');
    expect(await awbs('?needs_human=true')).toEqual([b.awb, a.awb, d.awb, c.awb]);
    const rows = (await list('?needs_human=true')).conversations;
    expect(rows.at(-1).waiting_since).toBeNull();
    // The customer writes again: waiting again, from now.
    await c.say('Are you there?');
    expect((await list('?needs_human=true')).conversations.find((r: any) => r.awb === c.awb).waiting_since).not.toBeNull();
    // Newest: by the last message.
    expect((await awbs('?sort=newest'))[0]).toBe(c.awb);
  });

  it('every filter runs in the query, alone and together', async () => {
    const plain = await chat({ brand: 'Mamaearth' });
    const asked = await chat({ language: 'ta', reason: 'ADDRESS_ISSUE', source: 'demo' });
    await asked.say('I want to talk to a person');
    const booked = await chat({ source: 'eval' });
    await booked.say('tomorrow evening');
    await booked.say('yes');
    const stopped = await chat();
    await stopped.say('STOP');
    const mine = await chat({ reason: 'COD_NOT_READY' });
    await post(asha, `/conversations/${mine.id}/takeover`);
    const his = await chat();
    await post(ravi, `/conversations/${his.id}/takeover`);

    const all = [plain, asked, booked, stopped, mine, his].map((c) => c.awb).sort();
    const found = async (query: string, who?: Who) => (await awbs(query, who)).sort();
    const of = (...cs: C[]) => cs.map((c) => c.awb).sort();
    expect(await found('')).toEqual(all);
    expect(await found('?needs_human=true')).toEqual(of(asked, mine, his));
    expect(await found('?state=resolved')).toEqual(of(booked));
    expect(await found('?state=closed,opted_out')).toEqual(of(stopped));
    expect(await found('?mode=agent')).toEqual(of(plain, asked, booked, stopped));
    expect(await found('?mode=human')).toEqual(of(mine, his));
    expect(await found('?mode=me')).toEqual(of(mine));
    expect(await found('?mode=me', ravi)).toEqual(of(his));
    expect(await found('?reason=ADDRESS_ISSUE')).toEqual(of(asked));
    expect(await found('?brand=mamaearth')).toEqual(of(plain));
    expect(await found('?outcome=reattempt')).toEqual(of(booked));
    expect(await found('?outcome=none')).toEqual(of(plain, asked, mine, his));
    expect(await found('?outcome=opted_out')).toEqual(of(stopped));
    expect(await found('?source=demo')).toEqual(of(asked));
    expect(await found('?source=eval')).toEqual(of(booked));
    expect(await found(`?q=${plain.awb}`)).toEqual(of(plain));
    expect(await found('?q=dlvfake')).toEqual(all);
    expect(await found('?q=%25')).toEqual([]);
    expect(await found('?language=hinglish')).toEqual([]);
    expect(await found('?mode=human&reason=COD_NOT_READY&brand=boat')).toEqual(of(mine));
    expect(await found('?mode=human&reason=ADDRESS_ISSUE')).toEqual([]);
  });

  it('pages on the server; a page past the end is empty and still has the total', async () => {
    for (let i = 0; i < 5; i++) await chat();
    const pages = [];
    for (const page of [1, 2, 3]) pages.push(await list(`?per_page=2&page=${page}`));
    expect(pages.map((p) => [p.total, p.page, p.per_page, p.conversations.length])).toEqual([[5, 1, 2, 2], [5, 2, 2, 2], [5, 3, 2, 1]]);
    expect(new Set(pages.flatMap((p) => p.conversations.map((c: any) => c.id))).size).toBe(5);
    expect(await list('?page=9')).toMatchObject({ total: 5, conversations: [] });
  });

  it('an unknown value is 400', async () => {
    for (const bad of ['state=nope', 'state=resolved,nope', 'mode=x', 'reason=x', 'language=fr', 'outcome=x', 'source=x', 'sort=x', 'page=0', 'per_page=51', 'needs_human=maybe']) {
      expect([bad, (await get(`/conversations?${bad}`)).status]).toEqual([bad, 400]);
    }
  });
});

describe('GET /conversations/{id}', () => {
  it('messages with sender, name, time and language; the shipment card; never the full name or phone', async () => {
    const c = await chat({ name: 'Karthik Prasad', language: 'hi' });
    await c.say('kal shaam ko bhej do');
    await post(asha, `/conversations/${c.id}/takeover`);
    await post(asha, `/conversations/${c.id}/messages`, { text: 'Hello from the team' });
    const { status, body, text } = await get(`/conversations/${c.id}`);
    expect(status).toBe(200);
    expect(body.messages.map((m: any) => [m.from, m.by, m.language])).toEqual([
      ['bot', null, 'hi'], ['customer', null, 'hinglish'], ['bot', null, 'hinglish'], ['team', 'Asha', 'en'],
    ]);
    expect(body).toMatchObject({
      id: c.id, state: 'confirming', mode: 'human', holder: 'Asha', held_by_me: true, opted_out: false, write_running: false,
      viewer: { phone_access: true, demo_tools: true },
      shipment: {
        id: c.shipmentId, awb: c.awb, brand: 'boAt', item: 'Earbuds', cod_amount: 499, payment_mode: 'COD', attempt_no: 1,
        customer: 'Karthik P.', reason_code: 'CUSTOMER_NOT_REACHABLE', line1: 'Flat 1, Test Road', city: 'Mumbai', pincode: '400001',
      },
      draft: { goals: ['reattempt'], date: '2026-12-24', slot: 'evening' }, missing: [], booking: null, writes: [],
    });
    expect(body.proposal.text).toContain('24');
    expect(text).not.toContain('Prasad');
    expect(text).not.toMatch(/90000\d{5}/);
    expect((await get(`/conversations/${c.id}`, ravi)).body.held_by_me).toBe(false);
    expect((await get(`/conversations/${c.id}`, judge)).body.viewer.phone_access).toBe(false);
  });

  it('says what is missing, and which days and slots can be booked now: never a Sunday or a closed slot', async () => {
    const c = await chat({ reason: 'ADDRESS_ISSUE' });
    await c.say('my pincode is 400021');
    const { body } = await get(`/conversations/${c.id}`);
    expect(body.draft).toMatchObject({ pincode: '400021' });
    expect(body.missing).toEqual(['line1', 'landmark']);
    // Wednesday 10:00: this morning has closed.
    expect(body.bookable.map((d: any) => [d.date, d.slots.length])).toEqual([['2026-12-23', 2], ['2026-12-24', 3], ['2026-12-25', 3], ['2026-12-26', 3]]);
    // Thursday: Sunday is now inside the 3 days. Yesterday's cookie is too old, so sign in again.
    jump(24 * 3600_000);
    expect((await get(`/conversations/${c.id}`, await signedIn('Asha'))).body.bookable.map((d: any) => d.date)).not.toContain('2026-12-27');
  });

  it('a write: status, tries, how it was confirmed and only the last 8 characters of its key', async () => {
    const c = await chat();
    await c.say('tomorrow evening');
    fake.loseResponse(1, 'reattempt');
    await c.say('yes');
    const { body, text } = await get(`/conversations/${c.id}`);
    const [w] = await db<{ id: string }>`select id from tms_writes`;
    expect(body.writes).toHaveLength(1);
    expect(body.writes[0]).toMatchObject({ id: w!.id.slice(-8), kind: 'reattempt', status: 'confirmed', attempts: 2, confirmed_by: 'retry', body: { date: '2026-12-24', slot: 'evening' } });
    expect(text).not.toContain(w!.id);
    expect(body.booking).toEqual({ date: '2026-12-24', slot: 'evening' });
    const events = (await get(`/shipments/${c.shipmentId}/timeline`)).body.events.filter((e: any) => e.write);
    expect(new Set(events.map((e: any) => e.write))).toEqual(new Set([w!.id.slice(-8)]));
  });

  it('write_running while the TMS has not answered, so the page disables its buttons', async () => {
    const c = await chat();
    await c.say('tomorrow evening');
    fake.failBefore(50, 'reattempt');
    await services.engine.handleCustomerMessage(c.id, 'yes', { deadlineAt: now().getTime() + 6500 });
    expect((await get(`/conversations/${c.id}`)).body).toMatchObject({ state: 'write_pending', write_running: true, writes: [{ status: 'unknown' }] });
  });

  it('a change after a booking that a person must decide is shown as the requested change', async () => {
    const c = await chat();
    await q.saveSetting(db, 'tms_change_policy', { second_reattempt: 'human' });
    await c.say('tomorrow evening');
    await c.say('yes');
    await c.say('make it Friday morning');
    await c.say('yes');
    expect((await get(`/conversations/${c.id}`)).body).toMatchObject({
      state: 'needs_human', handoff_reason: 'change_after_booking', requested: [{ kind: 'reattempt', body: { date: '2026-12-25', slot: 'morning' } }],
    });
    await post(asha, `/conversations/${c.id}/takeover`);
    expect((await get(`/conversations/${c.id}`)).body.requested).toHaveLength(1);
    const res = await post(asha, `/conversations/${c.id}/actions`, { kind: 'reattempt', date: '2026-12-25', slot: 'morning', replace: true });
    expect(res.body.status).toBe('confirmed');
    expect((await get(`/conversations/${c.id}`)).body.requested).toEqual([]);
  });

  it('unchanged_since_takeover: true until the TMS confirms a change after the takeover', async () => {
    const c = await chat();
    const unchanged = async () => (await get(`/conversations/${c.id}`)).body.unchanged_since_takeover;
    // A booking from before the takeover does not count.
    await c.say('tomorrow evening');
    await c.say('yes');
    expect(await unchanged()).toBe(false);
    await post(asha, `/conversations/${c.id}/takeover`);
    expect(await unchanged()).toBe(true);
    await post(asha, `/conversations/${c.id}/messages`, { text: 'I will book Friday for you' });
    expect(await unchanged()).toBe(true);
    // Refused by the TMS: still nothing changed.
    fake.reject('payment-mode', 'NOPE');
    await post(asha, `/conversations/${c.id}/actions`, { kind: 'prepaid' });
    expect(await unchanged()).toBe(true);
    await post(asha, `/conversations/${c.id}/actions`, { kind: 'prepaid' });
    expect(await unchanged()).toBe(false);
    // The next takeover starts from nothing again.
    await post(asha, `/conversations/${c.id}/release`);
    await post(ravi, `/conversations/${c.id}/takeover`);
    expect(await unchanged()).toBe(true);
  });

  it('after STOP: opted out, with no approved replies to insert', async () => {
    const c = await chat();
    await c.say('STOP');
    expect((await get(`/conversations/${c.id}`)).body).toMatchObject({ state: 'opted_out', opted_out: true, approved_replies: [], write_running: false });
  });

  it('approved replies are templates in the customer\'s language that the server lets through, and never "done"', async () => {
    const c = await chat({ language: 'ta' });
    const { approved_replies: replies } = (await get(`/conversations/${c.id}`)).body;
    expect(replies.length).toBeGreaterThan(3);
    expect(replies.map((r: any) => r.text)).toContain(render('ask.day_slot', 'ta'));
    expect(replies.some((r: any) => r.key.startsWith('done.'))).toBe(false);
    await post(asha, `/conversations/${c.id}/takeover`);
    for (const lang of LANGS) {
      await db`update conversations set reply_language = ${lang} where id = ${c.id}`;
      for (const r of (await get(`/conversations/${c.id}`)).body.approved_replies) {
        if (r.key !== 'reply.money') expect([lang, r.key, blockedOpsText(r.text)]).toEqual([lang, r.key, null]);
        expect([lang, r.key, (await post(asha, `/conversations/${c.id}/messages`, { text: r.text })).status]).toEqual([lang, r.key, 201]);
      }
    }
  });

  it('an unknown id is 404', async () => {
    expect((await get(`/conversations/${NOBODY}`)).status).toBe(404);
    expect((await get('/conversations/abc')).status).toBe(404);
    expect((await get(`/shipments/${NOBODY}/timeline`)).status).toBe(404);
  });
});

describe('GET /conversations/{id}/pincode/{pincode}', () => {
  it('answers the same rules as the address action, before the form is sent', async () => {
    const c = await chat();
    const check = (pin: string) => get(`/conversations/${c.id}/pincode/${pin}`);
    expect(await check('400021')).toMatchObject({ status: 200, body: { ok: true } });
    expect((await check('40002')).body.error).toMatchObject({ code: 'invalid_pincode', message: expect.stringContaining('6 digits') });
    expect((await check('110016')).body.error.message).toContain('Mumbai');
    fake.unservedPincodes.add('400099');
    expect(await check('400099')).toMatchObject({ status: 422 });
    expect(fake.writesTo('address')).toHaveLength(0);
  });
});

describe('GET /shipments/{id}/timeline', () => {
  it('every event, oldest first, with the text of the message or question it is about', async () => {
    const c = await chat();
    await c.say('tomorrow evening');
    await c.say('yes');
    const { events } = (await get(`/shipments/${c.shipmentId}/timeline`)).body;
    expect(events.map((e: any) => e.type)).toEqual([
      'ndr_received', 'message_sent', 'message_received', 'message_read', 'message_sent', 'message_received', 'message_read',
      'customer_confirmed', 'tms_write_started', 'tms_write_confirmed', 'message_sent',
    ]);
    expect(events[2]).toMatchObject({ actor: 'customer', text: 'tomorrow evening' });
    expect(events[3].data).toMatchObject({ reader: 'local', confidence: expect.any(String), intents: expect.any(Array) });
    expect(events[7].text).toContain('Shall I book delivery');
    const n = await db`select 1 from shipment_events where shipment_id = ${c.shipmentId}`;
    expect(events).toHaveLength(n.length);
  });

  it('the hand-off, a "no", an abuse close and a chat that opens again are on it, and so is who did what', async () => {
    const silent = await chat();
    await silent.timer();
    await silent.timer();
    const { events } = (await get(`/shipments/${silent.shipmentId}/timeline`)).body;
    expect(events.at(-1)).toMatchObject({ type: 'handed_to_ops', data: { reason: 'no_reply' } });

    const no = await chat();
    await no.say('tomorrow evening');
    await no.say('no');
    const declined = (await get(`/shipments/${no.shipmentId}/timeline`)).body.events.find((e: any) => e.type === 'customer_declined');
    expect(declined).toMatchObject({ actor: 'customer', text: expect.stringContaining('Shall I book delivery') });

    const rude = await chat();
    await rude.say('you are a bloody idiot');
    expect(await types(rude)).toContain('conversation_closed');
    await rude.say('tomorrow evening');
    expect(await types(rude)).toContain('conversation_reopened');

    await post(ravi, `/conversations/${no.id}/takeover`);
    expect((await get(`/shipments/${no.shipmentId}/timeline`)).body.events.at(-1)).toMatchObject({ type: 'human_took_over', actor: 'human', by: 'Ravi' });
  });
});

describe('GET /brands', () => {
  it('all brands with their settings, for an agent too', async () => {
    await chat({ brand: 'Mamaearth' });
    const { status, body } = await get('/brands', judge);
    expect(status).toBe(200);
    expect(body.brands).toEqual([{
      key: 'mamaearth', name: 'Mamaearth', auto_contact: true, tone: 'friendly', allowed_actions: ['reattempt', 'address', 'prepaid', 'rto'],
      languages: ['en', 'hinglish', 'hi', 'ta'], remind_after_min: 60, handoff_after_min: 60,
    }]);
  });
});
