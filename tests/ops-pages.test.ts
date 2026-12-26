// The last console pages: Not contacted (10.5), Brands (10.8), Status (10.9), and the home page's data.
import { afterEach, describe, expect, it } from 'vitest';
import { LANGS } from '../src/chat/templates.ts';
import { openingText } from '../src/chat/opening.ts';
import { now } from '../src/clock.ts';
import { log } from '../src/log.ts';
import * as q from '../src/db/queries.ts';
import { openingPreview } from '../web/src/opening-preview.ts';
import { makeOpsApp } from './ops-app.ts';
import { jump } from './world.ts';

type World = Awaited<ReturnType<typeof makeOpsApp>>;
let w: World;
const open = async (env: Record<string, string> = {}) => {
  w = await makeOpsApp({ env });
  return w.user('Asha');
};
afterEach(() => w.end());

// An NDR that is saved and not contacted, as the first import leaves it.
async function saved(o: { brand?: string; reason?: string; phone?: string; firstImport?: boolean; closed?: boolean } = {}) {
  const { open: _open, ...record } = w.fake.addNdr('tms_own_key', { name: 'Kavya Ram', language: 'en', ...(o.brand ? { brand: o.brand } : {}), ...(o.reason ? { reason: o.reason } : {}), ...(o.phone ? { phone: o.phone } : {}) });
  const ids = await w.services.hooks.ingest(w.tenantId, record as any);
  await w.db`update ndrs set first_import = ${o.firstImport ?? false}, tms_status = ${o.closed ? 'closed' : 'open'} where id = ${ids.ndrId}`;
  return { awb: record.awb, id: ids.shipmentId };
}

describe('GET /shipments?contacted=false', () => {
  it('open NDRs with no chat, each with the reason nobody was contacted', async () => {
    const asha = await open({ MAX_AUTO_OPEN: '1', PILOT_BRANDS: 'boAt' });
    const stop = await w.chat({ phone: '9811122233' });
    await stop.say('STOP');
    await w.chat(); // One open chat: the limit is reached.
    const pilot = await saved({ brand: 'Zen Home' });
    const limit = await saved({ firstImport: true, reason: 'ADDRESS_ISSUE' });
    const opted = await saved({ phone: '9811122233' });
    const waiting = await saved();
    await saved({ closed: true });
    // An opt-out counts more than the brand.
    const both = await saved({ brand: 'Zen Home', phone: '9811122233' });

    const get = async (query = '') => (await w.call(asha, 'GET', `/shipments?contacted=false${query}`)).body;
    const body = await get();
    expect(body).toMatchObject({ total: 5, page: 1, per_page: 50 });
    expect(Object.fromEntries(body.shipments.map((s: any) => [s.awb, s.why]))).toEqual({
      [pilot.awb]: 'not_pilot', [limit.awb]: 'limit', [opted.awb]: 'opted_out', [waiting.awb]: 'waiting', [both.awb]: 'opted_out',
    });
    expect(body.shipments.find((s: any) => s.awb === limit.awb)).toMatchObject({
      id: limit.id, brand: 'boAt', customer: 'Kavya R.', reason_code: 'ADDRESS_ISSUE', attempt_no: 1, attempted_at: expect.any(String),
    });
    expect(JSON.stringify(body)).not.toMatch(/Kavya Ram|98111/);

    const awbs = async (query: string) => (await get(query)).shipments.map((s: any) => s.awb).sort();
    expect(await awbs('&why=opted_out')).toEqual([opted.awb, both.awb].sort());
    expect(await awbs('&why=opted_out&brand=boat')).toEqual([opted.awb]);
    expect(await awbs('&reason=ADDRESS_ISSUE')).toEqual([limit.awb]);
    expect(await get('&per_page=2&page=3')).toMatchObject({ total: 5, shipments: [expect.anything()] });
    for (const bad of ['?contacted=true', '?contacted=false&why=x', '?contacted=false&reason=x', '']) expect((await w.call(asha, 'GET', `/shipments${bad}`)).status).toBe(400);
    expect((await w.call(null, 'GET', '/shipments?contacted=false')).status).toBe(401);
  });

  it('with places free under the limit, a first-import NDR only waits for the next check', async () => {
    const asha = await open({ MAX_AUTO_OPEN: '5' });
    await saved({ firstImport: true });
    expect((await w.call(asha, 'GET', '/shipments?contacted=false')).body.shipments).toMatchObject([{ why: 'waiting' }]);
  });

  it('Start chat sends the first message and takes the row off the list; an opted-out customer is refused', async () => {
    const asha = await open({ PILOT_BRANDS: 'Wakefit' });
    const stop = await w.chat({ phone: '9811122233' });
    await stop.say('STOP');
    const a = await saved();
    const b = await saved({ phone: '9811122233' });
    const res = await w.call(asha, 'POST', `/shipments/${a.id}/start`);
    expect(res.status).toBe(201);
    expect((await w.call(asha, 'GET', `/conversations/${res.body.conversation_id}`)).body.messages).toHaveLength(1);
    expect((await w.call(asha, 'POST', `/shipments/${b.id}/start`)).body.error.code).toBe('opted_out');
    expect((await w.call(asha, 'GET', '/shipments?contacted=false')).body.shipments.map((s: any) => s.awb)).toEqual([b.awb]);
  });
});

describe('GET /status', () => {
  const status = async (who: Awaited<ReturnType<typeof open>>) => (await w.call(who, 'GET', '/status')).body;

  it('sync, TMS calls, LLM, leaks, change policy, version and start time', async () => {
    const asha = await open({ LLM_MODEL: 'fake', LLM_DAILY_CAP_INR: '7' });
    const calls = w.fake.requests.length;
    await saved();
    expect(await status(asha)).toEqual({
      version: expect.stringMatching(/^\d+\.\d+\.\d+$/), started_at: expect.any(String),
      sync: { on: false, last_webhook_at: null, last_success_at: null, ndrs_imported: 0, import_done: false, pages_left: null },
      tms: { calls, max: 28, window_s: 61, paused_until: null },
      llm: { model: 'fake', off: null, failures_last_hour: 0, cost_today_inr: 0, cap_inr: 7 },
      demo: { on: true, failures_today: 0, last_failure_at: null, last_failure: null, backup_until: null, backup_max: 60 },
      demo_backups_today: 0,
      possible_address_leaks: 0,
      tms_change_policy: { second_reattempt: 'auto', rto_after_reattempt: 'auto', reattempt_after_rto: 'recent', second_address: 'auto' },
    });
    // Reading it calls neither the TMS nor, with nothing changed, the database.
    w.count.queries = 0;
    await status(asha);
    expect([w.count.queries, w.fake.requests.length]).toEqual([0, calls]);
    expect((await w.call(null, 'GET', '/status')).status).toBe(401);
  });

  it('counts the import, a webhook, the calls of the window and a 429 pause', async () => {
    const asha = await open();
    for (let i = 0; i < 120; i++) w.fake.addNdr('tms_own_key', { brand: 'Zen Home' });
    await w.services.sync.firstImport();
    expect((await status(asha)).sync).toMatchObject({ ndrs_imported: 120, import_done: true, pages_left: 0 });
    expect((await status(asha)).tms.calls).toBe(3);
    await w.app.inject({ method: 'POST', url: `/api/webhooks/tms/${'w'.repeat(40)}`, payload: { hello: 1 } });
    expect((await status(asha)).sync.last_webhook_at).toEqual(expect.any(String));
    jump(62_000);
    expect((await status(asha)).tms.calls).toBe(0);
    w.fake.rateLimit(20);
    const read = w.services.ops.tms.findNdr(await w.services.ops.tenantFor(w.tenantId), 'X', { priority: 2, deadlineAt: now().getTime() + 1000 }).catch(() => {});
    await new Promise((r) => setTimeout(r, 50));
    expect(Date.parse((await status(asha)).tms.paused_until)).toBeGreaterThan(now().getTime());
    await read;
  });

  it('an import that stopped half way says how many pages are left', async () => {
    const asha = await open();
    for (let i = 0; i < 160; i++) w.fake.addNdr('tms_own_key', { brand: 'Zen Home' });
    let pages = 0;
    // The third page never comes.
    w.fake.onRead = () => {
      if (++pages > 2) w.fake.dropTenant('tms_own_key');
    };
    await w.services.sync.firstImport().catch(() => {});
    expect((await status(asha)).sync).toMatchObject({ ndrs_imported: 100, import_done: false, pages_left: 2 });
  });

  it('possible address leaks come from the timeline, so a restart does not lose them', async () => {
    const asha = await open();
    const c = await w.chat();
    await q.insertEvent(w.db, { tenantId: w.tenantId, shipmentId: c.shipmentId, conversationId: c.id, type: 'message_read', actor: 'agent', data: { intents: [], possible_address_leak: true } });
    expect((await status(asha)).possible_address_leaks).toBe(1);
  });
});

describe('brands', () => {
  it('an admin\'s change alters the next opening, and the preview is word for word what is sent', async () => {
    await open();
    const boss = await w.user('Meera', 'admin');
    const first = await w.chat({ name: 'Kavya Ram' });
    const settings = { auto_contact: true, tone: 'formal', allowed_actions: ['reattempt', 'address'], languages: ['en', 'hi'], remind_after_min: 30, handoff_after_min: 45 } as const;
    const res = await w.app.inject({ method: 'PUT', url: '/api/ops/brands/boat', headers: { cookie: boss.cookie, 'x-requested-with': 'ops' }, payload: { ...settings } });
    expect(res.statusCode).toBe(200);
    const second = await w.chat({ name: 'Kavya Ram' });
    const opening = async (id: string) => (await q.openingText(w.db, id))[0]!;
    expect(await opening(first.id)).toMatch(/^Hi Kavya/);
    expect(await opening(second.id)).toMatch(/^Dear Kavya/);
    const preview = openingPreview({ name: 'boAt', tone: 'formal', languages: ['en', 'hi'], allowed_actions: ['reattempt', 'address'] }, 'CUSTOMER_NOT_REACHABLE');
    expect(preview.map((p) => p.lang)).toEqual(['en', 'hi']);
    expect(preview[0]!.text).toBe(await opening(second.id));
  });

  it('the preview follows the unsaved form: languages, tone, and no online payment when prepaid is off', async () => {
    await open();
    const brand = { name: 'boAt', tone: 'friendly' as const, languages: [...LANGS], allowed_actions: ['reattempt', 'prepaid'] };
    expect(openingPreview(brand, 'COD_NOT_READY').map((p) => p.lang)).toEqual(['en', 'hinglish', 'hi', 'ta']);
    expect(openingPreview(brand, 'COD_NOT_READY')[0]!.text).toMatch(/online/);
    expect(openingPreview({ ...brand, allowed_actions: ['reattempt'] }, 'COD_NOT_READY')[0]!.text).not.toMatch(/online/);
    expect(openingText({ reason: 'ADDRESS_ISSUE', remark: 'Pincode mismatch', lang: 'en', name: 'Kavya', brand: 'boAt', item: 'Earbuds', cod: 499, tone: 'friendly', prepaid: true }).text).toContain('the pincode does not match');
  });
});

describe('GET /api/home', () => {
  const home = async () => (await w.app.inject({ method: 'GET', url: '/api/home' }));

  it('gives the demo sign-in from the environment, needs no login and no database, and logs neither', async () => {
    await open({ DEMO_EMAIL: 'judge@demo.local', DEMO_PASSWORD: 'demo password 12' });
    const lines: string[] = [];
    const write = log.info;
    log.info = ((...a: unknown[]) => { lines.push(JSON.stringify(a)); }) as typeof log.info;
    w.count.queries = 0;
    const res = await home();
    log.info = write;
    expect(res.json()).toEqual({ demo_page: true, demo_sign_in: { email: 'judge@demo.local', password: 'demo password 12' } });
    expect(res.headers['cache-control']).toBe('no-store');
    expect(w.count.queries).toBe(0);
    expect(lines.join()).not.toMatch(/judge@demo|demo password/);
  });

  it('without both values, or with the admin\'s email, it gives no sign-in', async () => {
    await open({ DEMO_EMAIL: 'judge@demo.local' });
    expect((await home()).json()).toEqual({ demo_page: true, demo_sign_in: null });
    await w.end();
    await open({ DEMO_EMAIL: 'Boss@x.test', DEMO_PASSWORD: 'admin password 1', ADMIN_EMAIL: 'boss@x.test' });
    expect((await home()).json().demo_sign_in).toBeNull();
  });
});
