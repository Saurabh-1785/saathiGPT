// Section 15.4: R1 to R4, R8, R10 and R18 to R20, with a real Postgres (PGlite) and the fake TMS.
// The checks look at the fake TMS state and the outbox rows, not only at return values.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { now, runClockFrom, useRealClock } from '../../src/clock.ts';
import type { Db } from '../../src/db/client.ts';
import * as q from '../../src/db/queries.ts';
import { createTmsClient, type TmsTenant } from '../../src/tms/client.ts';
import { Limiter } from '../../src/tms/limiter.ts';
import { createWriteService } from '../../src/write/service.ts';
import { FakeTms } from '../fake-tms.ts';
import { testDb } from '../pglite.ts';

const KEY = 'tms_flow_key';
const FAST = { retryWaitsMs: [20, 40, 80, 160], readbackReserveMs: 300, leaseRetryMs: 20, callTimeoutMs: 300 };
const morning: q.Action = { kind: 'reattempt', body: { date: '2026-12-24', slot: 'morning', note: 'Booked by customer on chat' } };
const evening: q.Action = { kind: 'reattempt', body: { date: '2026-12-24', slot: 'evening', note: 'Booked by customer on chat' } };
const address: q.Action = { kind: 'address', body: { line1: 'Flat 2, New Road', landmark: 'SBI ATM', city: 'Mumbai', pincode: '400002' } };

let db: Db;
let fake: FakeTms;
let awb: string;
let tenantId: string;
let shipmentId: string;
let conversationId: string;

function tenant(): TmsTenant {
  return { apiKey: KEY, limiter: new Limiter({ max: 28, windowMs: 61_000, pollShare: 14 }) };
}

// One app copy. Two copies share the database and the TMS, but not their memory.
function app(instanceId = 'app-1') {
  const t = tenant();
  const tms = createTmsClient({ baseUrl: fake.baseUrl, timeoutMs: 300, fetch: fake.fetch });
  return createWriteService({ db, tms, tenantFor: async () => t, instanceId, timing: FAST });
}

const soon = (ms = 3000) => ({ deadlineAt: now().getTime() + ms, priority: 1 as const });

async function proposal(actions: q.Action[]) {
  const proposalId = await q.insertProposal(db, { conversationId, actions, confirmText: 'Shall I?', origin: 'agent' });
  const message = await q.insertMessage(db, { conversationId, sender: 'customer', body: 'yes', bodyMasked: 'yes' });
  return { conversationId, proposalId, messageId: message.id };
}

// The customer says yes to these actions, and the writes run inside the request.
async function yes(service: ReturnType<typeof app>, actions: q.Action[], ms = 3000) {
  const accepted = await service.acceptYes(await proposal(actions));
  if (accepted.verdict !== 'go') return { accepted, results: [] };
  const results = await service.runWrites(accepted.writes.map((w) => w.id), soon(ms));
  return { accepted, results };
}

const writeRows = () => db<{ id: string; kind: string; status: string; attempts: number; confirmed_by: string | null; last_http: number | null; next_attempt_at: Date | null }>`
  select id, kind, status, attempts, confirmed_by, last_http, next_attempt_at from tms_writes order by created_at`;
const bookings = () => fake.shipment(KEY, awb)!.timeline.filter((e) => e.event === 'REATTEMPT_SCHEDULED');

beforeEach(async () => {
  runClockFrom('2026-12-23T10:00:00+05:30');
  db = await testDb();
  fake = new FakeTms();
  fake.addTenant(KEY);
  awb = fake.addNdr(KEY, { city: 'Mumbai' }).awb;
  tenantId = await q.insertTenant(db, { kind: 'own', name: 'ndr-rescue', apiKeyHash: 'h', apiKeyEnc: 'e' });
  await q.upsertBrand(db, { key: 'boat', name: 'boAt', autoContact: true });
  shipmentId = await q.insertShipment(db, {
    tenantId, awb, brandKey: 'boat', customerName: 'Test Customer', phoneHash: 'phone-hash-1',
    line1: 'Flat 1, Test Road', city: 'Mumbai', pincode: '400001',
  });
  const ndrId = await q.insertNdr(db, { tenantId, shipmentId, ndrId: 'N1', reasonCode: 'CUSTOMER_NOT_REACHABLE', attemptedAt: now(), source: 'poll' });
  conversationId = await q.insertConversation(db, { tenantId, shipmentId, ndrId: ndrId!, source: 'live', chatToken: 't1', state: 'confirming', replyLanguage: 'en' });
});

afterEach(async () => {
  expect(fake.limitBreaks).toEqual([]);
  await db.end();
  useRealClock();
});

describe('a lost response never makes two bookings', () => {
  it('R1: response lost once on reattempt: one booking, two requests with the same key', async () => {
    fake.loseResponse(1, 'reattempt');
    const { results } = await yes(app(), [morning]);

    expect(results).toMatchObject([{ kind: 'reattempt', status: 'confirmed' }]);
    const [w] = await writeRows();
    expect(w).toMatchObject({ status: 'confirmed', confirmed_by: 'retry', attempts: 2 });
    expect(fake.writesTo('reattempt').map((r) => r.idem)).toEqual([w!.id, w!.id]);
    expect(bookings()).toHaveLength(1);
  });

  it('R2: 500 after the address was saved: one address change', async () => {
    fake.loseWith500(1, 'address');
    const { results } = await yes(app(), [address]);

    expect(results).toMatchObject([{ kind: 'address', status: 'confirmed' }]);
    expect(fake.shipment(KEY, awb)!.timeline.filter((e) => e.event === 'ADDRESS_UPDATED')).toHaveLength(1);
    expect(fake.shipment(KEY, awb)!.address.pincode).toBe('400002');
  });

  it('R3: three 500s before saving: one booking, four tries with one key', async () => {
    fake.failBefore(3, 'reattempt');
    const { results } = await yes(app(), [morning]);

    expect(results).toMatchObject([{ status: 'confirmed' }]);
    const [w] = await writeRows();
    expect(w).toMatchObject({ confirmed_by: 'retry', attempts: 4 });
    expect(new Set(fake.writesTo('reattempt').map((r) => r.idem))).toEqual(new Set([w!.id]));
    expect(fake.writesTo('reattempt')).toHaveLength(4);
    expect(bookings()).toHaveLength(1);
  });

  it('R4: every write response lost, reads work: the read-back confirms it', async () => {
    fake.loseResponse(99, 'reattempt');
    const { results } = await yes(app(), [morning]);

    expect(results).toMatchObject([{ status: 'confirmed' }]);
    const [w] = await writeRows();
    expect(w).toMatchObject({ status: 'confirmed', confirmed_by: 'readback' });
    expect(new Set(fake.writesTo('reattempt').map((r) => r.idem))).toEqual(new Set([w!.id]));
    expect(bookings()).toHaveLength(1);
    const events = await db<{ type: string; data: Record<string, unknown> }>`select type, data from shipment_events where type = 'tms_readback'`;
    expect(events).toMatchObject([{ data: { result: 'match' } }]);
  });

  it('starts the read-back with at least the reserve left, skipping a retry that would run past it', async () => {
    fake.hang(10_000, 99, 'reattempt');
    const deadlineAt = now().getTime() + 1500;
    const service = app();
    const accepted = await service.acceptYes(await proposal([morning]));
    if (accepted.verdict !== 'go') throw new Error('expected writes');
    const results = await service.runWrites(accepted.writes.map((w) => w.id), { deadlineAt, priority: 1 });

    const readback = fake.requests.find((r) => r.method === 'GET')!;
    expect(deadlineAt - readback.at).toBeGreaterThanOrEqual(FAST.readbackReserveMs);
    // Tries end at about 300, 620 and 960 ms. A fourth would end near 1,340 ms, past 1,200, so it is skipped.
    expect(fake.writesTo('reattempt')).toHaveLength(3);
    // The hung write is not saved yet, so the read-back cannot see it: the write stays unknown.
    expect(results).toMatchObject([{ status: 'unknown' }]);
    const [w] = await writeRows();
    expect(w!.next_attempt_at).not.toBeNull();
  });
});

describe('one "yes", one write', () => {
  it('R8: "yes" three times, two at the same moment: one write row, one booking', async () => {
    const service = app();
    const p = await proposal([morning]);
    const [a, b] = await Promise.all([service.acceptYes(p), service.acceptYes(p)]);
    const c = await service.acceptYes(p);
    const ids = [a, b, c].flatMap((r) => (r.verdict === 'go' ? r.writes.map((w) => w.id) : []));
    await Promise.all([service.runWrites(ids, soon()), service.runWrites(ids, soon())]);

    expect(await writeRows()).toHaveLength(1);
    expect(fake.writesTo('reattempt')).toHaveLength(1);
    expect(bookings()).toHaveLength(1);
  });

  it('R10: two app copies with the same write due: one request at a time, one booking', async () => {
    const one = app('app-1');
    const two = app('app-2');
    const accepted = await one.acceptYes(await proposal([morning]));
    if (accepted.verdict !== 'go') throw new Error('expected writes');
    const id = accepted.writes[0]!.id;
    fake.hang(150, 1, 'reattempt');
    const [r1, r2] = await Promise.all([one.runWrites([id], soon()), two.runWrites([id], soon())]);

    expect([r1[0]!.status, r2[0]!.status]).toEqual(['confirmed', 'confirmed']);
    expect(fake.writesTo('reattempt')).toHaveLength(1);
    expect(bookings()).toHaveLength(1);
  });

  it('does not send when the lease was lost before a retry', async () => {
    fake.failBefore(1, 'reattempt');
    fake.onWrite = async (n) => {
      if (n === 1) await db`update shipment_locks set holder = 'someone-else', fence = fence + 1, expires_at = now() + interval '1 minute'`;
    };
    const { results } = await yes(app(), [morning]);

    // The copy that lost the lease may not save its result either (section 4.6), so the row stays
    // `sending` for the new holder, or for the restart check, to retry with the same key.
    expect(results).toMatchObject([{ status: 'sending' }]);
    expect(fake.writesTo('reattempt')).toHaveLength(1);
  });
});

describe('409 OPTED_OUT', () => {
  it('R18: on the first try: rejected, the opt-out is saved on our side, no message', async () => {
    fake.optOut(KEY, awb);
    const { results } = await yes(app(), [morning]);

    expect(results).toMatchObject([{ status: 'rejected', optedOut: true }]);
    expect((await writeRows())[0]).toMatchObject({ status: 'rejected', last_http: 409 });
    expect(await db`select phone_hash from opt_outs where tenant_id = ${tenantId}`).toEqual([{ phone_hash: 'phone-hash-1' }]);
    expect(await db`select id from messages where sender <> 'customer'`).toEqual([]);
    expect(fake.writesTo('reattempt')).toHaveLength(1);
  });

  it('R19: after an unclear try, a read-back that does not match gives needs_human', async () => {
    fake.failBefore(1, 'reattempt');
    fake.onWrite = (n) => {
      if (n === 1) fake.optOut(KEY, awb);
    };
    const { results } = await yes(app(), [morning]);

    expect(results).toMatchObject([{ status: 'needs_human', optedOut: true }]);
    expect(fake.requests.filter((r) => r.method === 'GET')).toHaveLength(1);
    expect(bookings()).toHaveLength(0);
    expect(await db`select phone_hash from opt_outs`).toHaveLength(1);
  });

  it('R19: after an unclear try, a read-back that matches gives confirmed', async () => {
    fake.optOutBeforeReplay = true;
    fake.loseResponse(1, 'reattempt');
    fake.onWrite = (n) => {
      if (n === 2) fake.optOut(KEY, awb);
    };
    const { results } = await yes(app(), [morning]);

    expect(results).toMatchObject([{ status: 'confirmed', optedOut: true }]);
    expect((await writeRows())[0]).toMatchObject({ confirmed_by: 'readback' });
    expect(fake.requests.filter((r) => r.method === 'GET')).toHaveLength(1);
    expect(bookings()).toHaveLength(1);
  });

  it('an opt_out write that gets 409 OPTED_OUT is confirmed', async () => {
    fake.optOutBeforeReplay = true;
    fake.optOut(KEY, awb);
    const service = app();
    const id = await q.insertOptOutWrite(db, { tenantId, shipmentId, conversationId });
    const [r] = await service.runWrites([id], soon());

    expect(r).toMatchObject({ status: 'confirmed' });
  });
});

describe('change of mind', () => {
  it('R20: morning, evening, morning again: three writes, and the TMS holds the morning', async () => {
    const service = app();
    for (const action of [morning, evening, morning]) {
      const { results } = await yes(service, [action]);
      expect(results).toMatchObject([{ status: 'confirmed' }]);
    }
    expect((await writeRows()).map((w) => w.status)).toEqual(['confirmed', 'confirmed', 'confirmed']);
    expect(fake.writesTo('reattempt')).toHaveLength(3);
    expect(fake.shipment(KEY, awb)!.next_attempt).toEqual({ date: '2026-12-24', slot: 'morning' });
  });

  it('the same booking twice in a row makes no second write', async () => {
    const service = app();
    await yes(service, [morning]);
    const { accepted } = await yes(service, [morning]);

    expect(accepted).toMatchObject({ verdict: 'go', writes: [] });
    expect(fake.writesTo('reattempt')).toHaveLength(1);
  });

  it('creates no automatic write while the shipment has one in needs_human', async () => {
    const service = app();
    const first = await service.acceptYes(await proposal([morning]));
    if (first.verdict !== 'go') throw new Error('expected writes');
    await db`update tms_writes set status = 'needs_human', attempts = 1 where id = ${first.writes[0]!.id}`;
    const { accepted } = await yes(service, [address]);

    expect(accepted).toEqual({ verdict: 'human', reason: 'needs_human' });
    expect(await writeRows()).toHaveLength(1);
    expect(fake.requests).toHaveLength(0);
  });
});

describe('several actions in one "yes"', () => {
  it('runs them in order, and a rejected step cancels the later ones before they are sent', async () => {
    const unserved: q.Action = { kind: 'address', body: { ...address.body, pincode: '999999' } };
    const { results } = await yes(app(), [unserved, morning]);

    expect(results).toMatchObject([{ kind: 'address', status: 'rejected' }, { kind: 'reattempt', status: 'cancelled' }]);
    expect(fake.writesTo('reattempt')).toHaveLength(0);
  });
});
