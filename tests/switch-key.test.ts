// scripts/switch-key.ts: gives our own tenant another TMS key. The whole app over PGlite and the fake TMS.
// The checks look at what each key's TMS holds, the requests it got, and the database.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { switchKey } from '../scripts/switch-key.ts';
import { now } from '../src/clock.ts';
import { loadConfig } from '../src/config.ts';
import * as q from '../src/db/queries.ts';
import { buildServer, createServices } from '../src/server.ts';
import { ENV, makeOpsApp } from './ops-app.ts';

const OLD = 'tms_own_key';
const NEW = 'tms_new_key_never_print_me';
const PHONE = '9811122233';
const PILOTS = { PILOT_BRANDS: 'boAt,Wakefit' };

let w: Awaited<ReturnType<typeof makeOpsApp>>;
let printed: string[];
const restarted: { close: () => Promise<unknown> }[] = [];

beforeEach(async () => {
  w = await makeOpsApp({ env: PILOTS });
  w.fake.addTenant(NEW);
  printed = [];
});
afterEach(async () => {
  for (const r of restarted.splice(0)) await r.close();
  await w.end();
});

const run = (o: { newKey?: string; yes?: boolean; env?: Record<string, string> } = {}) =>
  switchKey({
    config: loadConfig({ ...ENV, ...PILOTS, ...o.env }), db: w.db, tmsFetch: w.fake.fetch,
    newKey: o.newKey ?? NEW, yes: o.yes ?? true, print: (line) => printed.push(line),
  });

// The app as it starts after TMS_API_KEY was changed.
function restart(env: Record<string, string> = {}) {
  w.services.stop();
  const services = createServices({ config: loadConfig({ ...ENV, ...PILOTS, TMS_API_KEY: NEW, ...env }), db: w.db, tmsFetch: w.fake.fetch, instanceId: 'after' });
  const app = buildServer(services);
  restarted.push({ close: async () => { services.stop(); await app.close(); } });
  return { services, app };
}

// An NDR that the sync saved and never contacted.
async function saved(o: Parameters<typeof w.fake.addNdr>[1] = {}) {
  const { open: _open, ...record } = w.fake.addNdr(OLD, o);
  return { ...(await w.services.hooks.ingest(w.tenantId, record as any)), awb: record.awb };
}
const chatsFor = (awb: string) => w.db`select 1 from conversations c join shipments s on s.id = c.shipment_id where s.awb = ${awb}`;
const writesOn = (key: string) => w.fake.requests.filter((r) => r.key === key && r.method === 'POST');
const TABLES = ['tenants', 'shipments', 'ndrs', 'conversations', 'messages', 'proposals', 'tms_writes', 'shipment_events', 'opt_outs', 'sync_state', 'app_settings'];
async function everything(): Promise<string> {
  const all = [];
  for (const t of TABLES) all.push(await w.db.query(`select * from ${t} x order by x::text`, []));
  return JSON.stringify(all);
}

// A "yes" that never reached the TMS: every try is answered with 500 before anything is saved.
async function openWrite(status: 'queued' | 'sending' | 'unknown', talk: string[], o: Parameters<typeof w.chat>[0] = {}) {
  const c = await w.chat(o);
  for (const text of talk) await c.say(text);
  w.fake.failBefore(1000);
  await w.services.engine.handleCustomerMessage(c.id, 'yes', { deadlineAt: now().getTime() + 1000 });
  w.fake.clearFaults();
  expect(await c.row()).toMatchObject({ state: 'write_pending' });
  await w.db`update tms_writes set status = ${status}, attempts = ${status === 'queued' ? 0 : 2} where conversation_id = ${c.id}`;
  return c;
}

describe('switch-key', () => {
  it('keeps the tenant row, and every opt-out survives: nobody who said STOP is contacted under the new key', async () => {
    const stop = await w.chat({ phone: PHONE });
    await stop.say('STOP');
    const before = await w.db`select * from opt_outs order by phone_hash`;
    expect(before).toHaveLength(1);

    expect(await run()).toMatchObject({ switched: true });
    expect(await w.db`select * from opt_outs order by phone_hash`).toEqual(before);
    const tenants = await w.db`select id, kind, key_status from tenants`;
    expect(tenants).toEqual([{ id: w.tenantId, kind: 'own', key_status: 'ok' }]);

    const again = w.fake.addNdr(NEW, { phone: PHONE });
    const other = w.fake.addNdr(NEW, { phone: '9811100000' });
    const { services } = restart();
    await services.demo.ready();
    await services.sync.firstImport();
    expect(await chatsFor(again.awb)).toHaveLength(0);
    expect(await chatsFor(other.awb)).toHaveLength(1);
  });

  it('an opt-out the TMS never confirmed stays open and is sent with the new key and the same Idempotency-Key', async () => {
    const c = await w.chat({ phone: PHONE });
    w.fake.failBefore(1000, 'opt-out');
    await w.services.engine.handleCustomerMessage(c.id, 'STOP', { deadlineAt: now().getTime() + 1000 });
    w.fake.clearFaults();
    await w.db`update tms_writes set status = 'unknown', next_attempt_at = ${new Date(now().getTime() - 1000)}`;
    const [write] = await w.db<{ id: string }>`select id from tms_writes where kind = 'opt_out'`;
    await run();
    expect(await w.db`select id, status from tms_writes`).toEqual([{ id: write!.id, status: 'unknown' }]);

    w.fake.addNdr(NEW, { awb: c.awb, phone: PHONE });
    const { services } = restart();
    await services.background();
    expect(w.fake.shipment(NEW, c.awb)!.opted_out).toBe(true);
    expect(writesOn(NEW).map((r) => [r.path, r.idem])).toEqual([[`/v1/shipments/${c.awb}/opt-out`, write!.id]]);
    expect(await w.db`select status from tms_writes`).toEqual([{ status: 'confirmed' }]);
  });

  it('no old booking, address, payment or return is sent with the new key: a person gets each one', async () => {
    const open = [
      await openWrite('queued', ['kal subah bhej do']),
      await openWrite('sending', ['I will pay online']),
      await openWrite('unknown', ['I do not want it, please return it']),
      await openWrite('unknown', ['My new address is Flat 204, Sea Breeze Apartments, Hill Road, Bandra West, near Mehboob Studio, 400050']),
    ];
    const kinds = await w.db<{ kind: string }>`select kind from tms_writes order by kind`;
    expect(kinds.map((k) => k.kind)).toEqual(['address', 'prepaid', 'reattempt', 'rto']);
    const done = await w.chat();
    await done.say('kal subah bhej do');
    await done.say('yes');

    expect(await run()).toMatchObject({ switched: true, writes: 4 });
    for (const c of open) {
      expect(await w.db`select status, next_attempt_at, last_error from tms_writes where conversation_id = ${c.id}`)
        .toEqual([{ status: 'needs_human', next_attempt_at: null, last_error: 'key_switched' }]);
      expect(await c.row()).toMatchObject({ state: 'needs_human', mode: 'agent' });
      const events = await w.db<{ type: string }>`select type from shipment_events where conversation_id = ${c.id} order by id desc limit 5`;
      expect(events.map((e) => e.type)).toEqual(expect.arrayContaining(['tms_write_failed', 'handed_to_ops']));
      // The worst case: the new key knows the same parcel.
      w.fake.addNdr(NEW, { awb: c.awb });
    }
    // What the TMS had confirmed is not touched.
    expect(await w.db`select status from tms_writes where conversation_id = ${done.id}`).toEqual([{ status: 'confirmed' }]);
    expect(await done.row()).toMatchObject({ state: 'resolved' });

    const oldCalls = w.fake.requests.filter((r) => r.key === OLD).length;
    const { services } = restart();
    await services.background();
    await services.demo.ready();
    await services.sync.firstImport();
    expect(writesOn(NEW)).toEqual([]);
    expect(w.fake.requests.filter((r) => r.key === OLD)).toHaveLength(oldCalls);
    for (const c of open) expect(w.fake.shipment(NEW, c.awb)).toMatchObject({ status: 'NDR', next_attempt: null, payment_mode: 'COD' });
  });

  it('a chat that a person holds stays with that person, and the bot says nothing in it', async () => {
    const asha = await w.user('Asha');
    const c = await openWrite('unknown', ['kal subah bhej do']);
    await w.call(asha, 'POST', `/conversations/${c.id}/takeover`);
    const said = await w.db`select id from messages where conversation_id = ${c.id}`;
    await run();
    expect(await c.row()).toMatchObject({ state: 'needs_human', mode: 'human' });
    expect(await w.db`select id from messages where conversation_id = ${c.id}`).toHaveLength(said.length);
  });

  it('the import runs again and messages new customers only, not those contacted, booked or purged under the old key', async () => {
    const talked = await w.chat({ phone: PHONE });
    const booked = await saved({ phone: '9811122244' });
    await q.markNdrClosed(w.db, booked.ndrId);
    const never = await saved({ phone: '9811122255', brand: 'boAt' });
    await w.db`insert into sync_state (tenant_id, import_done, next_page) values (${w.tenantId}, true, 40)
      on conflict (tenant_id) do update set import_done = true, next_page = 40`;

    expect(await run()).toMatchObject({ switched: true, forgotten: 1 });
    expect(await w.db`select import_done, next_page from sync_state`).toEqual([{ import_done: false, next_page: 1 }]);

    // The new key has the same people under other parcel numbers.
    const same = [PHONE, '9811122244'].map((phone) => w.fake.addNdr(NEW, { phone }));
    const fresh = w.fake.addNdr(NEW, { phone: '9811122255' });
    // The same key for the same account: the TMS lists the parcel nobody was contacted about again.
    w.fake.addNdr(NEW, { awb: never.awb, phone: '9811122266' });
    const { services, app } = restart();
    await services.demo.ready();
    await services.sync.firstImport();
    for (const n of same) expect(await chatsFor(n.awb)).toHaveLength(0);
    expect(await chatsFor(fresh.awb)).toHaveLength(1);
    expect(await chatsFor(never.awb)).toHaveLength(1);
    expect(await w.db`select 1 from messages where conversation_id = ${talked.id} and sender = 'agent'`).toHaveLength(1);

    // Neither does the 6-hour read, nor the recovery after another restart, and it costs no call per parcel.
    const calls = () => w.fake.requests.filter((r) => r.path.startsWith('/v1/ndr?awb=')).length;
    const before = calls();
    await services.sync.recover();
    await services.sync.fullRead();
    expect(calls()).toBe(before);
    for (const n of same) expect(await chatsFor(n.awb)).toHaveLength(0);

    // The console says why, and a delivery that fails after the switch is a new reason to write.
    const asha = await w.user('Asha');
    const res = await app.inject({ method: 'GET', url: '/api/ops/shipments?contacted=false', headers: { cookie: asha.cookie } });
    expect(res.json().shipments.map((s: any) => [s.awb, s.why]).sort()).toEqual(same.map((n) => [n.awb, 'old_customer']).sort());
    const later = w.fake.addNdr(NEW, { phone: PHONE });
    later.attempted_at = new Date(Date.now() + 60_000).toISOString();
    await services.sync.poll();
    expect(await chatsFor(later.awb)).toHaveLength(1);
  });

  it('the demo works after a restart, with a new parcel or with a saved one, and never with a parcel of the old key', async () => {
    const old = [];
    for (let i = 0; i < 5; i++) old.push(await saved({ brand: 'Wakefit', reason: 'COD_NOT_READY' }));
    await run();
    // The sync contacts nobody by itself here, so the spare parcel stays free for the demo.
    await w.db`update brands set auto_contact = false`;
    const { services, app } = restart();
    const demo = () => app.inject({ method: 'POST', url: '/api/demo/conversations', payload: { reason_code: 'COD_NOT_READY', language: 'en', customer_name: 'Visitor Name' } });
    const made = await demo();
    expect(made.statusCode).toBe(201);
    expect(w.fake.shipment(NEW, made.json().awb)).toBeDefined();

    w.fake.createFails = 500;
    expect((await demo()).statusCode).toBe(502);
    const spare = w.fake.addNdr(NEW, { brand: 'Wakefit', reason: 'COD_NOT_READY' });
    await services.sync.firstImport();
    const backup = await demo();
    expect(backup.statusCode).toBe(201);
    expect(backup.json().awb).toBe(spare.awb);
    for (const p of old) expect(await chatsFor(p.awb)).toHaveLength(0);
  });

  it('without --yes it only counts', async () => {
    await openWrite('unknown', ['kal subah bhej do']);
    await saved();
    const before = await everything();
    expect(await run({ yes: false })).toMatchObject({ switched: false, writes: 1, forgotten: 1 });
    expect(await everything()).toBe(before);
    expect(printed.join('\n')).toMatch(/Nothing was changed/);
  });

  it('a refused key, a TMS that is down, another tenant\'s key, our own key or a wrong ENCRYPTION_KEY changes nothing', async () => {
    await openWrite('unknown', ['kal subah bhej do']);
    w.fake.addTenant('judge_key');
    const { awb } = w.fake.addNdr('judge_key');
    await w.app.inject({ method: 'POST', url: '/api/eval/conversations', payload: { awb, tms_api_key: 'judge_key' } });
    const before = await everything();

    await expect(run({ newKey: 'refused_key_never_print_me' })).rejects.toThrow(/does not accept/);
    expect(w.fake.requests.filter((r) => r.key.startsWith('refused')).map((r) => [r.method, r.status])).toEqual([['GET', 401]]);
    await expect(run({ newKey: 'judge_key' })).rejects.toThrow(/another tenant/);
    await expect(run({ newKey: OLD })).rejects.toThrow(/already/);
    await expect(run({ newKey: '' })).rejects.toThrow(/NEW_TMS_API_KEY/);
    await expect(run({ env: { ENCRYPTION_KEY: Buffer.alloc(32, 9).toString('base64') } })).rejects.toThrow(/ENCRYPTION_KEY/);
    w.fake.failBefore(100, 'read');
    await expect(run()).rejects.toThrow(/did not answer/);
    w.fake.clearFaults();
    expect(await everything()).toBe(before);
  });

  it('is all or nothing: a failure at the end leaves the old key, the open write and the chat as they were', async () => {
    const c = await openWrite('unknown', ['kal subah bhej do']);
    await w.db`insert into sync_state (tenant_id, import_done) values (${w.tenantId}, true) on conflict (tenant_id) do update set import_done = true`;
    const before = await everything();
    await w.db.unsafe('alter table sync_state add constraint test_only check (import_done)');
    try {
      await expect(run()).rejects.toThrow();
    } finally {
      await w.db.unsafe('alter table sync_state drop constraint test_only');
    }
    expect(await everything()).toBe(before);
    expect(await c.row()).toMatchObject({ state: 'write_pending' });
  });

  it('never prints or saves the key in plain text', async () => {
    await run({ yes: false });
    await run();
    const [t] = await w.db<{ api_key_enc: string; api_key_hash: string }>`select api_key_enc, api_key_hash from tenants`;
    expect(printed.length).toBeGreaterThan(0);
    for (const secret of [NEW, OLD, t!.api_key_enc, t!.api_key_hash]) expect(printed.join('\n')).not.toContain(secret);
    expect(await everything()).not.toContain(NEW);
  });
});
