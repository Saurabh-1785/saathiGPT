// The TMS problems page (section 10.6): every write in `unknown`, `needs_human` or `rejected`, and what
// a person who looked in the TMS says about it.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { now } from '../src/clock.ts';
import { makeOpsApp, type Who } from './ops-app.ts';

let w: Awaited<ReturnType<typeof makeOpsApp>>;
let asha: Who;
beforeEach(async () => {
  w = await makeOpsApp();
  asha = await w.user('Asha');
});
afterEach(() => w.end());

const list = async (query = '') => (await w.call(asha, 'GET', `/writes${query}`)).body;
const FRI = { kind: 'reattempt', date: '2026-12-25', slot: 'morning' };

// 500 on the first try, then a refusal: after an unclear try that may only mean "already done", so a person must check.
async function needsChecking(name = 'Kavya Ram') {
  const c = await w.chat({ name });
  await c.say('tomorrow evening');
  w.fake.failBefore(1, 'reattempt');
  w.fake.reject('reattempt', 'BAD_DATE');
  await c.say('yes');
  return c;
}
async function refused() {
  const c = await w.chat({ brand: 'Mamaearth' });
  await c.say('tomorrow evening');
  w.fake.reject('reattempt', 'BAD_DATE');
  await c.say('yes');
  return c;
}
async function retrying() {
  const c = await w.chat();
  await c.say('tomorrow evening');
  w.fake.failBefore(1, 'reattempt');
  await w.services.engine.handleCustomerMessage(c.id, 'yes', { deadlineAt: now().getTime() + 6500 });
  return c;
}

describe('GET /writes', () => {
  it('shows each problem write with its shipment, change, tries, last error, next try and read-back; the ones to check first', async () => {
    const no = await refused();
    const check = await needsChecking();
    const open = await retrying();
    const fine = await w.chat();
    await fine.say('tomorrow evening');
    await fine.say('yes');

    const body = await list();
    expect(body).toMatchObject({ total: 3, page: 1, per_page: 50, counts: { needs_human: 1, unknown: 1, rejected: 1 } });
    expect(body.writes.map((x: any) => [x.awb, x.status])).toEqual([[check.awb, 'needs_human'], [open.awb, 'unknown'], [no.awb, 'rejected']]);
    expect(body.writes[0]).toMatchObject({
      conversation_id: check.id, brand: 'boAt', customer: 'Kavya R.', kind: 'reattempt', body: { date: '2026-12-24', slot: 'evening' },
      attempts: 2, last_http: 422, last_error: 'BAD_DATE', readback: 'no_match', checked: null, next_attempt_at: null,
    });
    expect(Date.parse(body.writes[1].next_attempt_at)).toBeGreaterThan(now().getTime());
    expect(body.writes[2]).toMatchObject({ brand: 'Mamaearth', attempts: 1, readback: null });
    expect(JSON.stringify(body)).not.toMatch(/Kavya Ram|90000\d{5}/);
  });

  it('filters by status, pages on the server, and needs a sign-in; an unknown status is 400', async () => {
    await refused();
    await refused();
    await needsChecking();
    expect((await list('?status=unknown,needs_human')).writes).toHaveLength(1);
    expect(await list('?status=rejected&per_page=1&page=2')).toMatchObject({ total: 2, counts: { needs_human: 1, rejected: 2 }, writes: [{ status: 'rejected' }] });
    expect(await list('?status=unknown')).toMatchObject({ total: 0, writes: [] });
    expect((await w.call(asha, 'GET', '/writes?status=confirmed')).status).toBe(400);
    expect((await w.call(null, 'GET', '/writes')).status).toBe(401);
  });
});

describe('settling', () => {
  const settle = (id: string, body: object) => w.call(asha, 'POST', `/writes/${id}/settle`, body);
  const settledEvents = async (shipmentId: string) =>
    (await w.call(asha, 'GET', `/shipments/${shipmentId}/timeline`)).body.events.filter((e: any) => e.actor === 'human' && e.type.startsWith('tms_write_'));

  it('"It is in the TMS": needs a note, sends nothing, is on the timeline with the name, and a new change is accepted again', async () => {
    const c = await needsChecking();
    const [x] = (await list()).writes;
    await w.call(asha, 'POST', `/conversations/${c.id}/takeover`);
    const act = (body: object) => w.call(asha, 'POST', `/conversations/${c.id}/actions`, body);
    expect((await act(FRI)).body.error.code).toBe('write_in_progress');
    const calls = w.fake.requests.length;

    expect((await settle(x.id, { in_tms: true })).status).toBe(400);
    expect((await settle(x.id, { in_tms: true, note: '   ' })).status).toBe(400);
    expect((await settle(x.id, { in_tms: true, note: 'Seen in the panel' })).status).toBe(200);
    expect(w.fake.requests).toHaveLength(calls);
    expect(await list()).toMatchObject({ total: 0 });
    expect(await settledEvents(c.shipmentId)).toMatchObject([{ type: 'tms_write_confirmed', by: 'Asha', data: { note: 'Seen in the panel' } }]);
    expect((await w.call(asha, 'GET', `/conversations/${c.id}`)).body).toMatchObject({ write_unclear: false, booking: { date: '2026-12-24', slot: 'evening' } });

    expect((await act({ ...FRI, replace: true })).body.status).toBe('confirmed');
    expect(c.tms().next_attempt).toMatchObject({ date: '2026-12-25', slot: 'morning' });
  });

  it('"It is not in the TMS": the same, and the row says who checked it instead of "refused"', async () => {
    const c = await needsChecking();
    const [x] = (await list()).writes;
    const calls = w.fake.requests.length;
    expect((await settle(x.id, { in_tms: false, note: '' })).status).toBe(400);
    expect((await settle(x.id, { in_tms: false, note: 'Not in the panel' })).status).toBe(200);
    expect(w.fake.requests).toHaveLength(calls);
    expect((await list()).writes).toMatchObject([{ status: 'rejected', checked: { by: 'Asha', note: 'Not in the panel' } }]);
    expect(await settledEvents(c.shipmentId)).toMatchObject([{ type: 'tms_write_rejected', by: 'Asha', data: { note: 'Not in the panel' } }]);

    // The bot has the chat again and the customer books: a new write, with a new key.
    await w.call(asha, 'POST', `/conversations/${c.id}/takeover`);
    await w.call(asha, 'POST', `/conversations/${c.id}/release`);
    await c.say('Friday morning');
    await c.say('yes');
    expect(c.tms().next_attempt).toMatchObject({ date: '2026-12-25', slot: 'morning' });
    expect(new Set(w.fake.writesTo('reattempt').map((r) => r.idem)).size).toBe(2);
  });
});
