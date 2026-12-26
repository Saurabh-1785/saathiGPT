// The backup of /demo: when the TMS cannot create a test NDR, the chat uses a saved open one of our own
// tenant. The whole app over PGlite and the fake TMS; the checks look at the fake TMS and the database.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { now, runClockFrom } from '../src/clock.ts';
import { log } from '../src/log.ts';
import { SOURCE } from '../web/src/words.ts';
import { makeOpsApp } from './ops-app.ts';

const KEY = 'tms_own_key';
const NOTICE = 'The TMS cannot create a new parcel right now, so this chat uses an existing test parcel. All customers are simulated.';

let w: Awaited<ReturnType<typeof makeOpsApp>>;
let ip = 0;

async function open(env: Record<string, string> = {}) {
  await w?.end();
  w = await makeOpsApp({ env });
  w.fake.createFails = 500;
}
beforeEach(() => open());
afterEach(() => vi.restoreAllMocks());
afterEach(async () => {
  await w.end();
  w = undefined as never;
});

type Parcel = Parameters<typeof w.fake.addNdr>[1];
// An NDR that the sync saved and never contacted.
async function saved(o: Parcel = {}) {
  const { open: _open, ...record } = w.fake.addNdr(KEY, { brand: 'Wakefit', reason: 'COD_NOT_READY', name: 'Asha Rao', city: 'Pune', language: 'hi', ...o });
  const ids = await w.services.hooks.ingest(w.tenantId, record as any);
  return { ...ids, awb: record.awb };
}
const demo = (o: { reason_code?: string; language?: string | null } = {}) =>
  w.app.inject({
    method: 'POST', url: '/api/demo/conversations', remoteAddress: `10.0.${Math.floor(++ip / 200)}.${ip % 200}`,
    payload: { reason_code: 'COD_NOT_READY', language: 'en', customer_name: 'Visitor Name', ...o },
  });
const creates = () => w.fake.requests.filter((r) => r.path === '/v1/sandbox/ndr').length;
const reads = () => w.fake.requests.filter((r) => r.path.startsWith('/v1/ndr?awb=')).map((r) => r.path.split('=')[1]);
const tokenOf = (res: { json: () => any }) => res.json().chat_url.slice(3);
const say = (token: string, text: string, id: string) =>
  w.app.inject({ method: 'POST', url: `/api/chat/${token}/messages`, payload: { text, client_msg_id: id }, remoteAddress: '10.9.0.1' });
const chats = () =>
  w.db<Record<string, any>>`
    select s.awb, c.source, c.state, c.reply_language from conversations c join shipments s on s.id = c.shipment_id order by c.created_at`;

describe('/demo while the TMS cannot create an NDR', () => {
  it('two visitors at the same moment get a working chat on different parcels, and one "yes" makes exactly one booking', async () => {
    const parcels = [
      await saved({ reason: 'CUSTOMER_NOT_REACHABLE' }),
      await saved({ reason: 'CUSTOMER_NOT_REACHABLE' }),
    ];
    const [a, b] = await Promise.all([demo({ reason_code: 'CUSTOMER_NOT_REACHABLE' }), demo({ reason_code: 'CUSTOMER_NOT_REACHABLE' })]);
    expect([a.statusCode, b.statusCode]).toEqual([201, 201]);
    expect([a.json().awb, b.json().awb].sort()).toEqual(parcels.map((p) => p.awb).sort());
    for (const res of [a, b]) {
      expect(res.json().notice).toBe(NOTICE);
      const page = await w.app.inject({ method: 'GET', url: `/api/chat/${tokenOf(res)}` });
      expect(page.json()).toMatchObject({ brand: 'Wakefit', language: 'en', can_write: true });
      expect(page.json().messages).toHaveLength(1);
    }

    await say(tokenOf(a), 'Tomorrow evening please', 'm1');
    expect(w.fake.writesTo('reattempt')).toHaveLength(0);
    // A double tap: the same "yes" twice at once.
    await Promise.all([say(tokenOf(a), 'yes', 'm2'), say(tokenOf(a), 'yes', 'm2')]);
    expect(w.fake.writesTo('reattempt').map((r) => r.path)).toEqual([`/v1/shipments/${a.json().awb}/reattempt`]);
    expect(await w.db`select 1 from tms_writes`).toHaveLength(1);
    expect(w.fake.shipment(KEY, a.json().awb)).toMatchObject({ status: 'REATTEMPT_SCHEDULED', next_attempt: { date: '2026-12-24', slot: 'evening' } });
    expect(w.fake.shipment(KEY, b.json().awb)).toMatchObject({ status: 'NDR', next_attempt: null });
    // The other chat works too.
    await say(tokenOf(b), 'Tomorrow evening please', 'n1');
    await say(tokenOf(b), 'yes', 'n2');
    expect(w.fake.shipment(KEY, b.json().awb)!.status).toBe('REATTEMPT_SCHEDULED');
    expect(w.fake.writesTo('reattempt')).toHaveLength(2);
  });

  it('keeps the parcel\'s own name and city, uses the visitor\'s language, changes nothing in the TMS, and is labelled "Demo (simulated)"', async () => {
    const p = await saved();
    const before = structuredClone(w.fake.shipment(KEY, p.awb));
    const res = await demo({ language: 'ta' });
    expect(res.json()).toMatchObject({ awb: p.awb, city: 'Pune' });
    expect(w.fake.shipment(KEY, p.awb)).toEqual(before);
    expect(w.fake.requests.filter((r) => r.method === 'POST' && r.path !== '/v1/sandbox/ndr')).toEqual([]);
    expect(await chats()).toMatchObject([{ awb: p.awb, source: 'demo', state: 'opening_sent', reply_language: 'ta' }]);
    expect(SOURCE.demo).toBe('Demo (simulated)');
    expect((await w.db`select customer_name, city, preferred_language from shipments`)[0]).toEqual({ customer_name: 'Asha Rao', city: 'Pune', preferred_language: 'hi' });
    const page = await w.app.inject({ method: 'GET', url: `/api/chat/${tokenOf(res)}` });
    expect(page.json().messages[0].text).toMatch(/[\u0B80-\u0BFF]/);
    expect(page.json().messages[0].text).not.toContain('Visitor');
  });

  it('language "not set": the parcel\'s city decides, not the language it was saved with', async () => {
    await saved({ city: 'Chennai', language: 'hi' });
    expect((await demo({ language: null })).statusCode).toBe(201);
    expect(await chats()).toMatchObject([{ reply_language: 'ta' }]);
  });

  it('takes only an open NDR with the same reason, of a pilot brand, with no chat and no STOP', async () => {
    await saved({ reason: 'ADDRESS_ISSUE' });
    await saved({ brand: 'Zen Home' });
    const taken = await saved();
    await w.services.engine.startConversation({ tenantId: w.tenantId, shipmentId: taken.shipmentId, ndrId: taken.ndrId, source: 'live' });
    const stopped = await w.chat({ brand: 'Wakefit', phone: '9811122233' });
    await stopped.say('STOP');
    await saved({ phone: '9811122233' });
    const { tenantId } = w;
    await w.db`update ndrs set tms_status = 'closed' where id = ${(await saved()).ndrId}`;
    expect((await demo()).statusCode).toBe(502);
    expect(reads()).toEqual([]);
    const fits = await saved();
    expect(tenantId).toBe(w.tenantId);
    expect((await demo()).json().awb).toBe(fits.awb);
  });

  it('reads the parcel from the TMS first: a closed one is saved as closed and the next is tried, at most 3', async () => {
    for (let i = 0; i < 2; i++) w.fake.closeNdr(KEY, (await saved({ city: 'Mumbai' })).awb);
    const good = await saved();
    expect((await demo()).json().awb).toBe(good.awb);
    expect(reads()).toHaveLength(3);
    expect(await w.db`select 1 from ndrs where tms_status = 'closed'`).toHaveLength(2);

    for (let i = 0; i < 4; i++) w.fake.closeNdr(KEY, (await saved()).awb);
    const res = await demo();
    expect(res.statusCode).toBe(502);
    expect(reads()).toHaveLength(6);
    // Parcels that were not used do not count for the day.
    expect(await w.db`select 1 from ndrs where demo_claimed_at is not null`).toHaveLength(1);
  });

  it('after a failure the next visitors go straight to the backup for 5 minutes; then the TMS is asked again', async () => {
    for (let i = 0; i < 4; i++) await saved();
    expect((await demo()).json().notice).toBe(NOTICE);
    expect(creates()).toBe(3);
    w.fake.createFails = null;
    expect((await demo()).json().notice).toBe(NOTICE);
    expect(creates()).toBe(3);
    runClockFrom(new Date(now().getTime() + 5 * 60_000 + 1000).toISOString());
    const fresh = await demo();
    expect(fresh.statusCode).toBe(201);
    expect(fresh.json().notice).toBeUndefined();
    expect(creates()).toBe(4);
  });

  it('inside those 5 minutes, with no spare parcel left, the TMS is asked again', async () => {
    await saved();
    await demo();
    w.fake.createFails = null;
    const res = await demo();
    expect(res.statusCode).toBe(201);
    expect(res.json().notice).toBeUndefined();
  });

  it.each(['network', 'hang'] as const)('also for a %s failure', async (how) => {
    await open({ TMS_TIMEOUT_MS: '100' });
    w.fake.createFails = how;
    const p = await saved();
    expect((await demo()).json()).toMatchObject({ awb: p.awb, notice: NOTICE });
    expect(creates()).toBe(3);
  });

  it.each([
    [400, 'tms_refused'], [401, 'tms_key_rejected'], [403, 'tms_key_rejected'],
  ])('never for a %i: one try, no backup, and a message that says why', async (status, code) => {
    await saved();
    w.fake.createFails = status;
    const res = await demo();
    expect(res.statusCode).toBe(502);
    expect(res.json().error.code).toBe(code);
    expect(creates()).toBe(1);
    expect(await chats()).toEqual([]);
    // It does not open the 5 minutes either.
    w.fake.createFails = null;
    expect((await demo()).json().notice).toBeUndefined();
  });

  it('a 429 is no reason for the backup: the key pauses, and the visitor hears that the TMS is busy', async () => {
    await saved();
    w.fake.rateLimit(20);
    w.fake.createFails = null;
    const res = await demo();
    expect([res.statusCode, res.json().error.code]).toEqual([502, 'tms_busy']);
    expect(w.services.ops.status().tms.paused_until).not.toBeNull();
    expect(await chats()).toEqual([]);
  });

  it('at most 60 backup parcels a day, counted in the database, even for visitors at the same moment', async () => {
    for (let i = 0; i < 3; i++) await saved();
    const used = await saved({ reason: 'ADDRESS_ISSUE' });
    // 59 used earlier today.
    await w.db`insert into ndrs (tenant_id, shipment_id, ndr_id, reason_code, attempted_at, source, demo_claimed_at)
      select ${w.tenantId}, ${used.shipmentId}, 'OLD' || i, 'OTHER', now(), 'poll', ${now()} from generate_series(1, 59) i`;
    const answers = await Promise.all([demo(), demo()]);
    expect(answers.map((r) => r.statusCode).sort()).toEqual([201, 502]);
    runClockFrom('2026-12-24T00:01:00+05:30');
    expect((await demo()).statusCode).toBe(201);
  });

  it('STOP works as in any other chat: one opt-out in the TMS, and the parcel is never used again', async () => {
    const p = await saved();
    const res = await demo();
    await say(tokenOf(res), 'STOP', 's1');
    expect(w.fake.shipment(KEY, p.awb)!.opted_out).toBe(true);
    expect(w.fake.writesTo('opt-out')).toHaveLength(1);
    expect(await chats()).toMatchObject([{ state: 'opted_out' }]);
    expect((await demo()).statusCode).toBe(502);
  });

  it('the TMS stops answering while the parcel is read: 502, and the parcel is free again', async () => {
    await saved();
    w.fake.onRead = () => {
      if (w.fake.requests.at(-1)!.path.startsWith('/v1/ndr?awb=')) w.fake.failBefore(1);
    };
    const res = await demo();
    expect([res.statusCode, res.json().error.code]).toEqual([502, 'tms_unavailable']);
    expect(await w.db`select 1 from ndrs where demo_claimed_at is not null`).toHaveLength(0);
    w.fake.onRead = undefined;
    w.fake.clearFaults();
    expect((await demo()).statusCode).toBe(201);
  }, 60_000);

  it('the Status page shows the failures and the backup; the log has the code and never the customer', async () => {
    const warn = vi.spyOn(log, 'warn');
    const asha = await w.user('Asha');
    const p = await saved();
    const status = async () => (await w.call(asha, 'GET', '/status')).body;
    expect((await status()).demo).toEqual({ on: true, failures_today: 0, last_failure_at: null, last_failure: null, backup_until: null, backup_max: 60 });
    expect((await status()).demo_backups_today).toBe(0);
    await demo();
    const s = await status();
    expect(s.demo).toMatchObject({ failures_today: 3, last_failure: '500 INTERNAL', last_failure_at: expect.any(String), backup_until: expect.any(String) });
    expect(s.demo_backups_today).toBe(1);
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).toContain(p.awb);
    for (const value of ['Asha Rao', 'Visitor', 'Pune']) expect(logged).not.toContain(value);
  });
});
