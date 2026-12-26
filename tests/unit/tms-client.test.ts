import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { now } from '../../src/clock.ts';
import { createTmsClient, TmsError, type TmsTenant } from '../../src/tms/client.ts';
import { Limiter } from '../../src/tms/limiter.ts';
import { FakeTms } from '../fake-tms.ts';

const KEY = 'tms_test_key';
let fake: FakeTms;
let tms: ReturnType<typeof createTmsClient>;
let tenant: TmsTenant;
let rejected: number[];

function newTenant(key: string): TmsTenant {
  return { apiKey: key, limiter: new Limiter({ max: 28, windowMs: 61_000, pollShare: 14 }), onKeyRejected: (s) => rejected.push(s) };
}

// Runs a promise while moving the fake clock forward.
async function run<T>(p: Promise<T>, ms = 15 * 60_000): Promise<T> {
  const settled = p.then((v) => ({ v }), (e: unknown) => ({ e }));
  await vi.advanceTimersByTimeAsync(ms);
  const r = await settled;
  if ('e' in r) throw r.e;
  return r.v;
}

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-23T04:30:00Z'), toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  fake = new FakeTms();
  fake.addTenant(KEY);
  tms = createTmsClient({ baseUrl: fake.baseUrl, timeoutMs: 5000, fetch: fake.fetch });
  rejected = [];
  tenant = newTenant(KEY);
});

afterEach(() => {
  expect(fake.limitBreaks).toEqual([]);
  vi.useRealTimers();
});

const customer = { priority: 1 as const };
const read = { priority: 2 as const };
const booking = { date: '2026-12-24', slot: 'evening', note: 'Booked by customer on chat' };

describe('reads', () => {
  it('finds one NDR by AWB, or null', async () => {
    const ndr = fake.addNdr(KEY, { city: 'Pune' });
    const found = await run(tms.findNdr(tenant, ndr.awb, read));
    expect(found?.ndr_id).toBe(ndr.ndr_id);
    expect(found?.address.city).toBe('Pune');
    expect(found?.status).toBe('open');
    expect(await run(tms.findNdr(tenant, 'NOPE', read))).toBeNull();
  });

  it('retries a 500 and succeeds', async () => {
    const ndr = fake.addNdr(KEY);
    fake.failBefore(2, 'read');
    const s = await run(tms.getShipment(tenant, ndr.awb, read));
    expect(s.status).toBe('NDR');
    expect(fake.requests).toHaveLength(3);
  });

  it('gives up after 5 tries', async () => {
    const ndr = fake.addNdr(KEY);
    fake.failBefore(99, 'read');
    await expect(run(tms.getShipment(tenant, ndr.awb, read))).rejects.toMatchObject({ kind: 'unavailable' });
    expect(fake.requests).toHaveLength(5);
  });

  it('stops all calls on the key for Retry-After after a 429', async () => {
    const ndr = fake.addNdr(KEY);
    fake.rateLimit(20);
    const start = now().getTime();
    await run(tms.getShipment(tenant, ndr.awb, read));
    expect(fake.requests).toHaveLength(2);
    expect(fake.requests[1]!.at - start).toBeGreaterThanOrEqual(20_000);
  });

  it('marks the key rejected on 401', async () => {
    const other = newTenant('wrong_key');
    await expect(run(tms.getShipment(other, 'X', read))).rejects.toMatchObject({ kind: 'key_rejected', status: 401 });
    expect(rejected).toEqual([401]);
  });

  it('names the bad fields, not their values, when the shape is wrong', async () => {
    const stub = async () => new Response(JSON.stringify({ awb: 'A1', status: 7, phone: '9876543210' }), { status: 200 });
    const client = createTmsClient({ baseUrl: 'https://tms.test', timeoutMs: 5000, fetch: stub });
    const e = await run(client.getShipment(tenant, 'A1', read)).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(TmsError);
    expect((e as TmsError).kind).toBe('bad_shape');
    expect((e as TmsError).message).toContain('status');
    expect((e as TmsError).message).not.toContain('9876543210');
  });

  it('follows next_page until null, 50 per page', async () => {
    for (let i = 0; i < 120; i++) fake.addNdr(KEY);
    const pages: number[] = [];
    let rows = 0;
    await run(tms.listOpenNdrs(tenant, 1, async (page, data) => {
      pages.push(page);
      rows += data.length;
    }, { priority: 5 }));
    expect(pages).toEqual([1, 2, 3]);
    expect(rows).toBe(120);
  });
});

describe('the limit, end to end', () => {
  it('imports 2,000 NDRs and a burst of customer calls with never more than 28 calls in any 60 s', async () => {
    for (let i = 0; i < 2000; i++) fake.addNdr(KEY);
    let rows = 0;
    const importing = tms.listOpenNdrs(tenant, 1, async (_p, data) => void (rows += data.length), { priority: 5 });
    const awbs = Array.from({ length: 60 }, (_, i) => `DLVFAKE${100001 + i}`);
    const customers = awbs.map((awb) => tms.getShipment(tenant, awb, read));
    await run(Promise.all([importing, ...customers]), 20 * 60_000);

    expect(rows).toBe(2000);
    expect(fake.requests).toHaveLength(40 + 60);
    expect(fake.maxInAnyMinute(KEY)).toBeLessThanOrEqual(28);
  });

  it('gives two keys their own 28 each', async () => {
    const KEY2 = 'tms_second_key';
    fake.addTenant(KEY2);
    const t2 = newTenant(KEY2);
    const a = fake.addNdr(KEY);
    const b = fake.addNdr(KEY2);
    const calls = [
      ...Array.from({ length: 28 }, () => tms.getShipment(tenant, a.awb, read)),
      ...Array.from({ length: 28 }, () => tms.getShipment(t2, b.awb, read)),
    ];
    await run(Promise.all(calls), 1000);
    expect(fake.requests).toHaveLength(56);
  });
});

describe('writes: one attempt, a plain answer', () => {
  it('books, and a second call with the same key is a replay with one booking', async () => {
    const ndr = fake.addNdr(KEY);
    const first = await run(tms.write(tenant, 'reattempt', ndr.awb, booking, 'key-1', customer));
    const second = await run(tms.write(tenant, 'reattempt', ndr.awb, booking, 'key-1', customer));

    expect(first).toMatchObject({ outcome: 'ok', replay: false });
    expect(second).toMatchObject({ outcome: 'ok', replay: true });
    const s = fake.shipment(KEY, ndr.awb)!;
    expect(s.next_attempt).toEqual({ date: '2026-12-24', slot: 'evening' });
    expect(s.timeline.filter((e) => e.event === 'REATTEMPT_SCHEDULED')).toHaveLength(1);
    expect(fake.writesTo('reattempt').map((r) => r.idem)).toEqual(['key-1', 'key-1']);
  });

  it('reports a lost response as unclear, and the same key then finds the saved booking', async () => {
    const ndr = fake.addNdr(KEY);
    fake.loseResponse(1, 'reattempt');
    expect(await run(tms.write(tenant, 'reattempt', ndr.awb, booking, 'key-1', customer))).toMatchObject({ outcome: 'unclear', error: 'network' });
    expect(await run(tms.write(tenant, 'reattempt', ndr.awb, booking, 'key-1', customer))).toMatchObject({ outcome: 'ok', replay: true });
    expect(fake.shipment(KEY, ndr.awb)!.timeline.filter((e) => e.event === 'REATTEMPT_SCHEDULED')).toHaveLength(1);
  });

  it('reports a 500 after saving as unclear', async () => {
    const ndr = fake.addNdr(KEY);
    fake.loseWith500(1, 'address');
    const body = { line1: 'Flat 2, New Road', landmark: 'SBI ATM', city: 'Mumbai', pincode: '400002' };
    expect(await run(tms.write(tenant, 'address', ndr.awb, body, 'key-a', customer))).toMatchObject({ outcome: 'unclear', status: 500 });
    expect(fake.shipment(KEY, ndr.awb)!.address.pincode).toBe('400002');
  });

  it('reports a timeout as unclear', async () => {
    const ndr = fake.addNdr(KEY);
    fake.hang(10_000);
    expect(await run(tms.write(tenant, 'rto', ndr.awb, { reason: 'Customer does not want it' }, 'key-r', customer))).toMatchObject({ outcome: 'unclear', error: 'timeout' });
  });

  it('reports 422 as rejected, with the TMS code', async () => {
    const ndr = fake.addNdr(KEY);
    const r = await run(tms.write(tenant, 'reattempt', ndr.awb, { ...booking, date: '2026-12-27' }, 'key-s', customer));
    expect(r).toMatchObject({ outcome: 'rejected', status: 422, code: 'BAD_DATE' });
  });

  it('reports 409 as a conflict, with the TMS code', async () => {
    const ndr = fake.addNdr(KEY);
    await run(tms.write(tenant, 'opt_out', ndr.awb, {}, 'key-o', customer));
    const r = await run(tms.write(tenant, 'reattempt', ndr.awb, booking, 'key-b', customer));
    expect(r).toMatchObject({ outcome: 'conflict', status: 409, code: 'OPTED_OUT' });
  });

  it('sends prepaid to /payment-mode and opt_out to /opt-out', async () => {
    const ndr = fake.addNdr(KEY);
    await run(tms.write(tenant, 'prepaid', ndr.awb, { mode: 'prepaid' }, 'key-p', customer));
    await run(tms.write(tenant, 'opt_out', ndr.awb, {}, 'key-o', customer));
    expect(fake.requests.map((r) => r.path)).toEqual([`/v1/shipments/${ndr.awb}/payment-mode`, `/v1/shipments/${ndr.awb}/opt-out`]);
  });

  it('reports a refused connection and a 429 as not sent', async () => {
    const ndr = fake.addNdr(KEY);
    fake.refuse(1);
    expect(await run(tms.write(tenant, 'reattempt', ndr.awb, booking, 'k', customer))).toMatchObject({ outcome: 'not_sent', reason: 'refused' });
    fake.rateLimit(20);
    expect(await run(tms.write(tenant, 'reattempt', ndr.awb, booking, 'k', customer))).toMatchObject({ outcome: 'not_sent', reason: 'rate_limited', retryAfterMs: 20_000 });
    expect(fake.shipment(KEY, ndr.awb)!.next_attempt).toBeNull();
  });

  it('does not send when the deadline passes while waiting for the limit', async () => {
    const ndr = fake.addNdr(KEY);
    await run(Promise.all(Array.from({ length: 28 }, () => tms.getShipment(tenant, ndr.awb, read))), 0);
    const r = await run(tms.write(tenant, 'reattempt', ndr.awb, booking, 'k', { priority: 1, deadlineAt: now().getTime() + 3000 }));
    expect(r).toMatchObject({ outcome: 'not_sent', reason: 'deadline' });
    expect(fake.writesTo('reattempt')).toHaveLength(0);
  });

  it('marks the key rejected on 401 and sends nothing more', async () => {
    const other = newTenant('wrong_key');
    expect(await run(tms.write(other, 'reattempt', 'X', booking, 'k', customer))).toMatchObject({ outcome: 'key_rejected', status: 401 });
    expect(rejected).toEqual([401]);
  });
});

describe('other calls', () => {
  it('checks a pincode', async () => {
    expect(await run(tms.checkPincode(tenant, '400001', read))).toEqual({ pincode: '400001', valid: true, serviceable: true });
    expect(await run(tms.checkPincode(tenant, '999999', read))).toMatchObject({ serviceable: false });
  });

  it('creates a sandbox NDR with one call, never retried', async () => {
    fake.failBefore(1);
    await expect(run(tms.createSandboxNdr(tenant, { reason_code: 'ADDRESS_ISSUE', language: null, customer_name: 'Test' }, { priority: 3 })))
      .rejects.toMatchObject({ kind: 'unavailable' });
    const ndr = await run(tms.createSandboxNdr(tenant, { reason_code: 'ADDRESS_ISSUE', language: 'ta', customer_name: 'Test' }, { priority: 3 }));
    expect(ndr.reason_code).toBe('ADDRESS_ISSUE');
    expect(fake.requests).toHaveLength(2);
  });

  it('a read has its answer or an error by the deadline, also when the last call hangs', async () => {
    const start = now().getTime();
    fake.hang(60_000, 9);
    let at = 0;
    const read = tms.checkPincode(tenant, '411001', { priority: 2, deadlineAt: start + 7000 }).finally(() => (at = now().getTime() - start));
    await expect(run(read)).rejects.toBeInstanceOf(TmsError);
    expect(at).toBeLessThanOrEqual(7000);
    expect(fake.requests.length).toBeGreaterThan(1);
  });
});
