// The metrics page's numbers (section 10.7), on rows where every number is known by hand.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { jump } from './world.ts';
import * as q from '../src/db/queries.ts';
import { noteChange } from '../src/live.ts';
import { makeOpsApp, type Who } from './ops-app.ts';

let w: Awaited<ReturnType<typeof makeOpsApp>>;
let asha: Who;
beforeEach(async () => {
  w = await makeOpsApp({ env: { GO_LIVE_AT: '2026-12-22T00:00:00+05:30', WA_MESSAGE_PRICE_INR: '0.1357' } });
  asha = await w.user('Asha');
  await q.upsertBrand(w.db, { key: 'boat', name: 'boAt', autoContact: true });
  await q.upsertBrand(w.db, { key: 'mamaearth', name: 'Mamaearth', autoContact: true });
});
afterEach(() => w.end());

const metrics = async (query = '') => (await w.call(asha, 'GET', `/metrics${query}`)).body;
const at = (ist: string) => new Date(`2026-12-${ist}:00+05:30`);

type Known = {
  first: string | null; // '22T10:00', Indian time
  attempted?: string; resolvedAfterMin?: number; state?: string; outcome?: string; closeReason?: string; replied?: boolean;
  sent?: number; llm?: number; writes?: string[]; brand?: string; source?: 'live' | 'demo' | 'eval';
  // Another chat for the parcel of this earlier row: a re-run.
  again?: Parcel;
};
type Parcel = { shipmentId: string; ndrId: string };
let made = 0;
async function row(k: Known): Promise<Parcel> {
  const n = ++made;
  const { db, tenantId } = w;
  const shipmentId = k.again?.shipmentId ?? await q.insertShipment(db, { tenantId, awb: `AWB${n}`, brandKey: k.brand ?? 'boat', customerName: 'Test Customer', line1: 'Flat 1', city: 'Mumbai', pincode: '400001' });
  const ndrId = k.again?.ndrId ?? await q.insertNdr(db, { tenantId, shipmentId, ndrId: `N${n}`, reasonCode: 'OTHER', attemptedAt: at(k.attempted ?? '15T09:00'), source: 'poll' });
  const id = await q.insertConversation(db, { tenantId, shipmentId, ndrId: ndrId!, source: k.source ?? 'live', chatToken: `t${n}`, state: k.state ?? 'resolved', replyLanguage: 'en' });
  const first = k.first ? at(k.first) : null;
  await db`update conversations set first_message_at = ${first}, outcome = ${k.outcome ?? null}, close_reason = ${k.closeReason ?? null},
    last_customer_at = ${k.replied === false ? null : first}, resolved_at = ${k.resolvedAfterMin === undefined ? null : new Date(first!.getTime() + k.resolvedAfterMin * 60_000)} where id = ${id}`;
  // Messages from the customer cost nothing and must not be counted.
  let messageId = '';
  for (const sender of ['customer', ...Array.from({ length: k.sent ?? 0 }, (_, i) => (i % 3 === 2 ? 'human' : 'agent'))] as const) {
    messageId = (await q.insertMessage(db, { conversationId: id, sender: sender as 'agent', body: 'x', bodyMasked: 'x' })).id;
  }
  if (k.llm) {
    await q.insertLlmCall(db, { conversationId: id, messageId, provider: 'fake', model: 'm', promptVersion: 'v1', inputTokens: 1, cachedTokens: 0, outputTokens: 1, costInr: k.llm, latencyMs: 1, result: 'ok' });
  }
  for (const by of k.writes ?? []) {
    await db`with p as (insert into proposals (conversation_id, actions, confirm_text, origin, status) values (${id}, '[]', 'x', 'agent', 'accepted') returning id)
      insert into tms_writes (tenant_id, shipment_id, conversation_id, proposal_id, kind, body, body_hash, status, confirmed_by, attempts)
      select ${tenantId}, ${shipmentId}, ${id}, p.id, 'reattempt', '{}', 'h', 'confirmed', ${by}, 1 from p`;
  }
  return { shipmentId, ndrId: ndrId! };
}

// 7 parcels. The superseded chat is an earlier run of one of them: it is no parcel of its own, but its
// messages, LLM cost and confirmed write are real. Not counted at all: too old, too new, no first message.
async function knownRows(): Promise<void> {
  await row({ first: '22T10:00', attempted: '22T09:40', outcome: 'reattempt', resolvedAfterMin: 10, sent: 3, llm: 0.05, writes: ['response'] });
  await row({ first: '22T12:00', attempted: '22T11:00', outcome: 'reattempt', resolvedAfterMin: 30, sent: 2, llm: 0.03, writes: ['retry'] });
  await row({ first: '21T10:00', outcome: 'address_updated', resolvedAfterMin: 20, sent: 2, llm: 0.02, writes: ['readback'] });
  await row({ first: '20T10:00', outcome: 'prepaid', resolvedAfterMin: 40, sent: 1, writes: ['human'], brand: 'mamaearth', source: 'demo' });
  // A booking, then an RTO: one chat, not rescued.
  await row({ first: '19T10:00', outcome: 'rto', resolvedAfterMin: 100, sent: 4, writes: ['response', 'response'] });
  const twice = await row({ first: '18T09:00', state: 'closed', closeReason: 'superseded', sent: 5, llm: 0.1, writes: ['response'], source: 'eval' });
  await row({ again: twice, first: '18T10:00', state: 'needs_human', replied: false, sent: 2, source: 'eval' });
  await row({ first: '17T00:00', state: 'opted_out', outcome: 'opted_out', sent: 2, writes: ['response'] });

  await row({ first: '16T23:59', outcome: 'reattempt', resolvedAfterMin: 1, sent: 5, llm: 9, writes: ['response'] });
  await row({ first: '24T00:00', outcome: 'reattempt', resolvedAfterMin: 1, sent: 5, llm: 9, writes: ['response'] });
  await row({ first: null, state: 'opted_out', outcome: 'opted_out' });
}

// The database stamps the first message with the real time, not the test clock.
const EVER = '?from=2020-01-01&to=2099-12-31';

describe('GET /metrics', () => {
  it('every number, on rows counted by hand, for the last 7 days', async () => {
    await knownRows();
    expect(await metrics()).toEqual({
      from: '2026-12-17', to: '2026-12-23', go_live_at: '2026-12-21T18:30:00.000Z',
      contacted: 7,
      replied: 6, replied_pct: 85.7,
      resolved: 5, resolved_pct: 71.4,
      rescued: 2, rescued_pct: 28.6,
      rescued_or_fixed: 4, rescued_or_fixed_pct: 57.1,
      median_minutes_to_resolve: 30,
      within_30: { ndrs: 2, in_time: 1, pct: 50 },
      needs_human: 1, needs_human_pct: 14.3,
      opted_out: 1, opted_out_pct: 14.3,
      by_outcome: { reattempt: 2, address_updated: 1, prepaid: 1, rto: 1 },
      write_health: { response: 5, retry: 1, readback: 1, human: 1 },
      messages_sent: 21, message_price_inr: 0.1357,
      // (0.20 + 21 × 0.1357) ÷ 2 = 1.52485
      cost_inr: { llm_total: 0.2, per_rescued_llm: 0.1, per_rescued_estimated_live: 1.52 },
    });
  });

  it('dates are Indian days, both ends included; brand and source filter every number', async () => {
    await knownRows();
    expect(await metrics('?from=2026-12-22&to=2026-12-22')).toMatchObject({ contacted: 2, rescued: 2, rescued_pct: 100, messages_sent: 5, write_health: { response: 1, retry: 1, readback: 0, human: 0 } });
    expect(await metrics('?from=2026-12-16&to=2026-12-16')).toMatchObject({ contacted: 1, rescued: 1 });
    expect(await metrics('?brand=mamaearth')).toMatchObject({ contacted: 1, by_outcome: { reattempt: 0, prepaid: 1 }, rescued_or_fixed_pct: 100, write_health: { response: 0, human: 1 } });
    expect(await metrics('?source=eval')).toMatchObject({ contacted: 1, needs_human: 1, resolved: 0 });
    expect(await metrics('?source=live,demo')).toMatchObject({ contacted: 6, needs_human: 0 });
  });

  it('nobody contacted: every rate, time and cost is null, never 0% or NaN', async () => {
    const res = await w.call(asha, 'GET', '/metrics');
    expect(res.body).toMatchObject({
      contacted: 0, replied_pct: null, resolved_pct: null, rescued_pct: null, rescued_or_fixed_pct: null, median_minutes_to_resolve: null,
      within_30: { ndrs: 0, in_time: 0, pct: null }, needs_human_pct: null, opted_out_pct: null, cost_inr: { llm_total: 0, per_rescued_llm: null, per_rescued_estimated_live: null },
    });
    expect(res.text).not.toMatch(/NaN|Infinity/);
  });

  it('contacted but nobody rescued: 0% is true, and a cost per rescued has no value', async () => {
    await row({ first: '22T10:00', state: 'needs_human', sent: 1, llm: 0.01 });
    expect(await metrics()).toMatchObject({ rescued_pct: 0, cost_inr: { llm_total: 0.01, per_rescued_llm: null, per_rescued_estimated_live: null } });
  });

  it('is kept in memory until the version changes, for each filter', async () => {
    await knownRows();
    const first = await metrics();
    await metrics('?brand=boat');
    w.count.queries = 0;
    for (let i = 0; i < 5; i++) expect(await metrics()).toEqual(first);
    await metrics('?from=2026-12-17&to=2026-12-23');
    await metrics('?brand=boat');
    expect(w.count.queries).toBe(0);
    noteChange();
    await metrics();
    expect(w.count.queries).toBeGreaterThan(0);
    // The next Indian day is another range.
    jump(15 * 3600_000);
    expect((await w.call(await w.user('Late'), 'GET', '/metrics')).body).toMatchObject({ from: '2026-12-18', to: '2026-12-24' });
  });

  it('a bad date, a range the wrong way round and an unknown source are 400; no sign-in is 401', async () => {
    for (const bad of ['from=2026-02-30', 'from=yesterday', 'from=2026-12-23&to=2026-12-22', 'source=x', 'junk=1']) {
      expect([bad, (await w.call(asha, 'GET', `/metrics?${bad}`)).status]).toEqual([bad, 400]);
    }
    expect((await w.call(null, 'GET', '/metrics')).status).toBe(401);
  });
});

describe('one parcel, several chats', () => {
  const one = { contacted: 1, replied_pct: 100, resolved: 1 };

  it('a re-run with no answer does not hide the earlier rescue; messages, cost and writes add up', async () => {
    const parcel = await row({ first: '22T10:00', attempted: '22T09:40', outcome: 'reattempt', resolvedAfterMin: 10, sent: 3, llm: 0.05, writes: ['response'] });
    await row({ again: parcel, first: '23T09:00', state: 'opening_sent', replied: false, sent: 1, llm: 0.03 });
    expect(await metrics()).toMatchObject({
      ...one, rescued: 1, rescued_pct: 100, median_minutes_to_resolve: 10, messages_sent: 4, by_outcome: { reattempt: 1 }, write_health: { response: 1 },
      // The first contact counts, not the re-run a day later.
      within_30: { ndrs: 1, in_time: 1, pct: 100 },
      cost_inr: { llm_total: 0.08, per_rescued_llm: 0.08, per_rescued_estimated_live: 0.62 },
    });
  });

  it('the newest chat with an outcome counts: booked, then returned in a re-run, is one return in both queries', async () => {
    const parcel = await row({ first: '20T10:00', outcome: 'reattempt', resolvedAfterMin: 5, sent: 2, writes: ['response'] });
    await row({ again: parcel, first: '21T10:00', outcome: 'rto', resolvedAfterMin: 7, sent: 2, writes: ['retry'] });
    await row({ again: parcel, first: '22T10:00', state: 'collecting', sent: 1 });
    expect(await metrics()).toMatchObject({ ...one, rescued: 0, by_outcome: { reattempt: 0, address_updated: 0, prepaid: 0, rto: 1 }, write_health: { response: 1, retry: 1 }, messages_sent: 5 });
  });

  it('the split by outcome never counts a parcel twice', async () => {
    const parcel = await row({ first: '20T10:00', outcome: 'prepaid', resolvedAfterMin: 5, sent: 1 });
    await row({ again: parcel, first: '21T10:00', outcome: 'address_updated', resolvedAfterMin: 5, sent: 1 });
    expect(await metrics()).toMatchObject({ ...one, rescued_or_fixed: 1, by_outcome: { reattempt: 0, address_updated: 1, prepaid: 0, rto: 0 } });
  });

  it('with no outcome anywhere, the newest chat counts', async () => {
    const parcel = await row({ first: '20T10:00', state: 'needs_human', replied: false, sent: 1 });
    await row({ again: parcel, first: '21T10:00', state: 'closed', closeReason: 'ops_closed', sent: 1 });
    expect(await metrics()).toMatchObject({ contacted: 1, replied: 1, needs_human: 0, resolved: 0 });
  });

  it('through the real test hook: book, then start the same AWB again', async () => {
    const ndr = w.fake.addNdr('tms_own_key', { language: 'en' });
    const post = async (url: string, payload: object) => (await w.app.inject({ method: 'POST', url: `/api/eval/conversations${url}`, payload })).json();
    const start = async () => (await post('', { awb: ndr.awb, tms_api_key: 'tms_own_key' })).conversation_id as string;
    const first = await start();
    await post(`/${first}/messages`, { text: 'tomorrow evening' });
    await post(`/${first}/messages`, { text: 'yes' });
    expect(await start()).not.toBe(first);
    expect(await metrics(EVER)).toMatchObject({ ...one, rescued: 1, messages_sent: 4 });
  });
});

describe('what the engine saves for the metrics', () => {
  it('a booking and then an RTO in a real chat is one return, not a rescue', async () => {
    const c = await w.chat();
    await c.say('tomorrow evening');
    await c.say('yes');
    expect(await metrics(EVER)).toMatchObject({ contacted: 1, rescued: 1, by_outcome: { reattempt: 1, rto: 0 } });
    await c.say('I do not want it any more, cancel the order');
    await c.say('yes');
    expect(c.tms().status).toBe('RTO_CONFIRMED');
    expect(await metrics(EVER)).toMatchObject({ contacted: 1, resolved: 1, rescued: 0, rescued_pct: 0, rescued_or_fixed: 0, by_outcome: { reattempt: 0, rto: 1 }, write_health: { response: 2 } });
  });

  it('STOP is an opt-out; after a booking the chat stays a rescue, because the booking stays', async () => {
    const stop = await w.chat();
    await stop.say('STOP');
    const both = await w.chat();
    await both.say('tomorrow evening');
    await both.say('yes');
    await both.say('STOP');
    expect([(await stop.row()).outcome, (await both.row()).outcome]).toEqual(['opted_out', 'reattempt']);
    expect(await metrics(EVER)).toMatchObject({ contacted: 2, opted_out: 1, opted_out_pct: 50, rescued: 1 });
  });

  it('a chat started for a customer who had already said STOP got no message, so nobody was contacted', async () => {
    const a = await w.chat({ phone: '9811122233' });
    await a.say('STOP');
    const b = await w.chat({ phone: '9811122233', source: 'eval' });
    expect(await b.row()).toMatchObject({ state: 'opted_out', first_message_at: null });
    expect(await metrics(EVER)).toMatchObject({ contacted: 1, opted_out: 1 });
  });
});
