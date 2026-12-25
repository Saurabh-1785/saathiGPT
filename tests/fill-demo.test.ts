// scripts/fill-demo.ts: simulated customers through the real engine. PGlite and the fake TMS.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fillConfig, fillDemo, pickSamples, type Sample } from '../scripts/fill-demo.ts';
import { makeOpsApp } from './ops-app.ts';

const KEY = 'tms_own_key';
const NAME = 'Kavya Raman';
let a: Awaited<ReturnType<typeof makeOpsApp>>;
let printed: string[];

beforeEach(async () => {
  a = await makeOpsApp();
  printed = [];
});
afterEach(async () => {
  expect(a.fake.limitBreaks).toEqual([]);
  await a.end();
});

const sample = (id: string, o: Partial<Sample> = {}): Sample => ({ id, reason: 'CUSTOMER_NOT_REACHABLE', city: 'Mumbai', turns: ['kal subah bhej do', 'haan'], ...o });

async function ndr(o: Parameters<typeof a.fake.addNdr>[1] = {}) {
  const { open: _open, ...record } = a.fake.addNdr(KEY, { name: NAME, ...o });
  await a.services.hooks.ingest(a.tenantId, record as any);
  return record;
}
const fill = (samples: Sample[], o: { dryRun?: boolean; shouldStop?: () => boolean } = {}) =>
  fillDemo({ services: a.services, tenantId: a.tenantId, pilotBrands: ['boAt', 'Mamaearth', 'Wakefit'], samples, print: (line) => printed.push(line), ...o });
const chats = () =>
  a.db<{ source: string; state: string; outcome: string | null; awb: string; brand: string; reason: string; city: string; turns: number }>`
    select c.source, c.state, c.outcome, s.awb, b.name as brand, n.reason_code as reason, s.city,
      (select count(*)::int from messages m where m.conversation_id = c.id and m.sender = 'customer') as turns
    from conversations c join shipments s on s.id = c.shipment_id join ndrs n on n.id = c.ndr_id join brands b on b.key = s.brand_key order by s.awb`;
const booked = (awb: string) => a.fake.shipment(KEY, awb)!.timeline.filter((t) => t.event === 'REATTEMPT_SCHEDULED').length;

describe('the choice of customers', () => {
  const all = Array.from({ length: 300 }, (_, i) => sample(`CONV${String(i + 1).padStart(3, '0')}`));

  it('is 40 different ones, always the same, whatever the order of the file', () => {
    const picked = pickSamples(all).map((s) => s.id);
    expect(new Set(picked).size).toBe(40);
    expect(pickSamples([...all].reverse()).map((s) => s.id)).toEqual(picked);
  });

  it('is not simply the first 40', () => {
    expect(pickSamples(all).map((s) => s.id)).not.toEqual(all.slice(0, 40).map((s) => s.id));
  });
});

describe('playing', () => {
  it('plays each customer on an NDR of a pilot brand with the same reason and city, and saves it as demo', async () => {
    await ndr({ brand: 'Plum' });
    await ndr({ brand: 'boAt', city: 'Pune' });
    await ndr({ brand: 'boAt', reason: 'COD_NOT_READY' });
    const fits = await ndr({ brand: 'Wakefit' });
    expect(await fill([sample('CONV001')])).toMatchObject({ played: 1, skipped: 0 });
    expect(await chats()).toMatchObject([{ awb: fits.awb, source: 'demo', state: 'resolved', outcome: 'reattempt', turns: 2 }]);
    expect(booked(fits.awb)).toBe(1);
    expect(a.fake.shipment(KEY, fits.awb)!.next_attempt).toEqual({ date: '2026-12-24', slot: 'morning' });
  });

  it('a customer who never answers gets only the first message', async () => {
    await ndr();
    await fill([sample('CONV001', { turns: [] })]);
    expect(await chats()).toMatchObject([{ state: 'opening_sent', turns: 0 }]);
  });

  it('skips a customer nothing fits, and says so', async () => {
    await ndr();
    expect(await fill([sample('CONV001'), sample('CONV002'), sample('CONV003', { city: 'Patna' })])).toMatchObject({ played: 1, skipped: 2 });
    expect(printed.join('\n')).toMatch(/skipped 2/i);
    expect(await chats()).toHaveLength(1);
  });

  it('never uses a shipment that has a chat, a customer who said STOP, or an NDR the TMS closed', async () => {
    const live = await a.chat({ source: 'live' });
    const stopped = await a.chat({ source: 'live', phone: '9000088888' });
    await stopped.say('STOP');
    await ndr({ phone: '9000088888' });
    const closed = await ndr();
    a.fake.closeNdr(KEY, closed.awb);
    expect(await fill([sample('CONV001')])).toMatchObject({ played: 0, skipped: 1 });
    expect((await chats()).filter((c) => c.source === 'demo')).toEqual([]);
    expect(booked(live.awb)).toBe(0);
    expect(await a.db`select n.tms_status from ndrs n join shipments s on s.id = n.shipment_id where s.awb = ${closed.awb}`).toEqual([{ tms_status: 'closed' }]);
  });
});

describe('stop and continue', () => {
  const three = [sample('CONV001'), sample('CONV002'), sample('CONV003')];

  it('a second run plays only the customers that are left', async () => {
    for (let i = 0; i < 6; i++) await ndr();
    let asked = 0;
    expect(await fill(three, { shouldStop: () => ++asked > 2 })).toMatchObject({ played: 2, stopped: true });
    expect(await fill(three)).toMatchObject({ played: 1, already: 2, skipped: 0 });
    expect(await fill(three)).toMatchObject({ played: 0, already: 3, skipped: 0 });
    const rows = await chats();
    expect(rows).toHaveLength(3);
    for (const r of rows) expect(booked(r.awb)).toBe(1);
  });

  it('a chat that was cut off goes on where it was, in the same chat', async () => {
    for (let i = 0; i < 3; i++) await ndr();
    const { engine } = a.services;
    let calls = 0;
    const cut = { ...a.services, engine: { ...engine, handleCustomerMessage: (...x: Parameters<typeof engine.handleCustomerMessage>) => {
      if (++calls === 2) throw new Error('laptop closed');
      return engine.handleCustomerMessage(...x);
    } } };
    await expect(fillDemo({ services: cut, tenantId: a.tenantId, pilotBrands: ['boAt'], samples: three.slice(0, 1), print: () => {} })).rejects.toThrow('laptop closed');
    expect(await chats()).toMatchObject([{ state: 'confirming', turns: 1 }]);
    expect(await fill(three.slice(0, 1))).toMatchObject({ played: 1 });
    expect(await chats()).toMatchObject([{ state: 'resolved', turns: 2 }]);
  });
});

it('--dry-run changes nothing, asks the TMS nothing, and counts the same', async () => {
  for (let i = 0; i < 2; i++) await ndr();
  const all = async () => JSON.stringify([await a.db`select * from ndrs`, await a.db`select * from shipments`, await a.db`select * from conversations`, await a.db`select * from app_settings`]);
  const before = await all();
  const calls = a.fake.requests.length;
  const three = [sample('CONV001'), sample('CONV002'), sample('CONV003')];
  expect(await fill(three, { dryRun: true })).toMatchObject({ played: 2, skipped: 1 });
  expect(await all()).toBe(before);
  expect(a.fake.requests).toHaveLength(calls);
  expect(await fill(three)).toMatchObject({ played: 2, skipped: 1 });
});

it('prints only counts: no name, phone, address, AWB, message or key', async () => {
  const one = await ndr();
  await fill([sample('CONV001', { turns: ['Flat 302, Shanti Apartments, landmark SBI ATM, 400021', 'haan'] })]);
  const text = printed.join('\n');
  for (const secret of ['Kavya', one.customer.phone, one.awb, 'Shanti', 'Flat', '400021', KEY, 'haan']) expect(text).not.toContain(secret);
});

it('uses at most 14 calls in 61 s, does not poll, and never a fixed clock', () => {
  const env = {
    PUBLIC_URL: 'http://localhost:8080', DATABASE_URL: 'postgresql://t:t@localhost:5432/t', TMS_BASE_URL: 'https://tms.test', TMS_API_KEY: KEY,
    TMS_WEBHOOK_SECRET: 'w'.repeat(40), ENCRYPTION_KEY: Buffer.alloc(32).toString('base64'), PHONE_HASH_KEY: Buffer.alloc(32).toString('base64'),
    SESSION_SECRET: Buffer.alloc(32).toString('base64'), LLM_MODEL: 'off', TMS_WINDOW_MAX: '28', TMS_WINDOW_MS: '1000', FAKE_NOW: '2026-12-23T10:00:00+05:30',
  };
  const c = fillConfig(env);
  expect(c).toMatchObject({ TMS_WINDOW_MAX: 14, SYNC_ENABLED: false });
  expect(c.TMS_WINDOW_MS).toBeGreaterThanOrEqual(61_000);
  expect(c.FAKE_NOW).toBeUndefined();
});
