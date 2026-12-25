// Section 15.4, W4 to W6: the start order of section 16.9, with the whole app as server.ts builds it.
// PGlite and the fake TMS.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { now, runClockFrom, useRealClock } from '../src/clock.ts';
import { loadConfig } from '../src/config.ts';
import type { Db } from '../src/db/client.ts';
import * as q from '../src/db/queries.ts';
import { maskText } from '../src/read/mask.ts';
import { buildServer, createServices } from '../src/server.ts';
import { FakeTms } from './fake-tms.ts';
import { testDb } from './pglite.ts';

const OWN_KEY = 'tms_own_key';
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
  SHARED_TEST_PHONES: '9876500000',
  LLM_MODEL: 'fake',
  SYNC_ENABLED: 'false',
};
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

let db: Db;
let fake: FakeTms;
const apps: { close: () => Promise<unknown> }[] = [];

function makeServices(o: { db?: Db; fetch?: typeof fetch; env?: Record<string, string> } = {}) {
  const services = createServices({ config: loadConfig({ ...ENV, ...o.env }), db: o.db ?? db, tmsFetch: o.fetch ?? fake.fetch, instanceId: 'start' });
  const app = buildServer(services);
  apps.push(app, { close: async () => services.stop() });
  return { services, app };
}

const start = (app: ReturnType<typeof buildServer>, awb: string) =>
  app.inject({ method: 'POST', url: '/api/eval/conversations', payload: { awb, tms_api_key: OWN_KEY } });

beforeEach(async () => {
  runClockFrom('2026-12-23T10:00:00+05:30');
  db = await testDb();
  fake = new FakeTms();
  fake.addTenant(OWN_KEY);
});

afterEach(async () => {
  for (const a of apps.splice(0)) await a.close();
  useRealClock();
});

// A booking left unclear by the copy that stopped 20 minutes ago.
async function oldUnclearWrite(): Promise<string> {
  const [tenant] = await db<{ id: string }>`select id from tenants where kind = 'own'`;
  const ndr = fake.addNdr(OWN_KEY, { brand: 'Wakefit' });
  await q.upsertBrand(db, { key: 'wakefit', name: 'Wakefit', autoContact: true });
  const shipmentId = await q.insertShipment(db, {
    tenantId: tenant!.id, awb: ndr.awb, brandKey: 'wakefit', customerName: 'Test Customer', phoneHash: 'phone-hash-old',
    line1: 'Flat 1, Test Road', city: 'Mumbai', pincode: '400001',
  });
  const ndrId = await q.insertNdr(db, { tenantId: tenant!.id, shipmentId, ndrId: 'OLD1', reasonCode: 'CUSTOMER_NOT_REACHABLE', attemptedAt: now(), source: 'poll' });
  const conversationId = await q.insertConversation(db, {
    tenantId: tenant!.id, shipmentId, ndrId: ndrId!, source: 'live', chatToken: 'old', state: 'confirming', replyLanguage: 'en',
  });
  const proposalId = await q.insertProposal(db, {
    conversationId, origin: 'agent', confirmText: 'Shall I?',
    actions: [{ kind: 'reattempt', body: { date: '2026-12-24', slot: 'morning', note: 'Booked by customer on chat' } }],
  });
  const msg = await q.insertMessage(db, { conversationId, sender: 'customer', body: 'yes', bodyMasked: 'yes' });
  const [write] = await q.acceptProposal(db, { conversationId, proposalId, messageId: msg.id });
  await db`update tms_writes set status = 'unknown', attempts = 1, first_sent_at = ${new Date(now().getTime() - 20 * 60_000)},
    next_attempt_at = ${new Date(now().getTime() - 60_000)} where id = ${write!.id}`;
  await db`update conversations set state = 'write_pending' where id = ${conversationId}`;
  return ndr.awb;
}

describe('start order (section 16.9)', () => {
  it('W4: the first request after a start is a test hook call: it is answered without waiting for the poll or the timers', async () => {
    await makeServices().services.ready();
    const oldAwb = await oldUnclearWrite();
    // The read-back of the old write is slow.
    let readbackDone = false;
    const slow: typeof fetch = async (input, init) => {
      if (String(input).includes(`/v1/shipments/${oldAwb}`) && (init?.method ?? 'GET') === 'GET') {
        await sleep(1500);
        const res = await fake.fetch(input, init);
        readbackDone = true;
        return res;
      }
      return fake.fetch(input, init);
    };
    const { services, app } = makeServices({ fetch: slow, env: { SYNC_ENABLED: 'true' } });
    await services.ready();
    const background = services.background();
    const polls = () => fake.requests.filter((r) => r.path.startsWith('/v1/ndr?status='));

    const ndr = fake.addNdr(OWN_KEY, { brand: 'Wakefit' });
    const t0 = Date.now();
    const res = await start(app, ndr.awb);
    expect(res.statusCode).toBe(200);
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(readbackDone).toBe(false);
    // The poll is on, and has not made a call that the customer would wait behind.
    expect(polls()).toEqual([]);
    expect(services.sync.status().startedAt).not.toBeNull();

    await background;
    expect(readbackDone).toBe(true);
  });

  it('W5: the database is asleep at start: /health answers at once; the first chat request waits and succeeds', async () => {
    let wake!: () => void;
    const awake = new Promise<void>((r) => (wake = r));
    let queries = 0;
    const tag = (async (strings: TemplateStringsArray, ...values: Parameters<Db>[1][]) => {
      queries++;
      await awake;
      return db(strings, ...values);
    }) as Db;
    const sleepy: Db = Object.assign(tag, {
      begin: async <T>(fn: (tx: Db) => Promise<T>) => {
        queries++;
        await awake;
        return db.begin(fn);
      },
      unsafe: db.unsafe,
      end: db.end,
    });
    const { services, app } = makeServices({ db: sleepy });
    void services.ready().catch(() => {});

    const t0 = Date.now();
    const health = await app.inject({ method: 'GET', url: '/health' });
    expect(health.statusCode).toBe(200);
    expect(Date.now() - t0).toBeLessThan(500);

    const ndr = fake.addNdr(OWN_KEY, { brand: 'Wakefit' });
    let answered = false;
    const pending = start(app, ndr.awb).then((r) => {
      answered = true;
      return r;
    });
    await sleep(200);
    expect(answered).toBe(false);
    expect(queries).toBeGreaterThan(0);

    wake();
    const res = await pending;
    expect(res.statusCode).toBe(200);
    expect(res.json().conversation_id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('W6: the daily cap was reached before a restart: after the restart the cap still holds', async () => {
    await makeServices().services.ready();
    const [tenant] = await db<{ id: string }>`select id from tenants where kind = 'own'`;
    const ndr = fake.addNdr(OWN_KEY, { brand: 'Wakefit' });
    await q.upsertBrand(db, { key: 'wakefit', name: 'Wakefit', autoContact: true });
    const shipmentId = await q.insertShipment(db, {
      tenantId: tenant!.id, awb: ndr.awb, brandKey: 'wakefit', customerName: 'Test Customer', phoneHash: 'p',
      line1: 'Flat 1', city: 'Mumbai', pincode: '400001',
    });
    const ndrId = await q.insertNdr(db, { tenantId: tenant!.id, shipmentId, ndrId: 'CAP1', reasonCode: 'CUSTOMER_NOT_REACHABLE', attemptedAt: now(), source: 'poll' });
    const conversationId = await q.insertConversation(db, { tenantId: tenant!.id, shipmentId, ndrId: ndrId!, source: 'live', chatToken: 'cap', state: 'collecting', replyLanguage: 'en' });
    const msg = await q.insertMessage(db, { conversationId, sender: 'customer', body: 'hm', bodyMasked: 'hm' });
    await db`insert into llm_calls (conversation_id, message_id, provider, model, prompt_version, cost_inr, latency_ms, result, created_at)
      values (${conversationId}, ${msg.id}, 'sarvam', 'm', 'v1', 10.5, 100, 'ok', ${now()})`;

    const { services } = makeServices();
    await services.ready();
    const answer = await services.llm!.read(maskText('kuch aur baat', []), { customerNames: [] });
    expect(answer.skipped).toBe('cap');
  });
});
