// Sections 3.5 and 15.5: takeover, hand-back and the console's actions, at the engine. S7, S8 and S9
// over HTTP are in tests/ops-routes.test.ts. PGlite, the fake TMS and a fake LLM the test can hold back.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { render } from '../../src/chat/templates.ts';
import { now } from '../../src/clock.ts';
import * as q from '../../src/db/queries.ts';
import type { LlmReader } from '../../src/read/reader.ts';
import { jump, makeWorld } from '../world.ts';

let w: Awaited<ReturnType<typeof makeWorld>>;
type Chat = Awaited<ReturnType<typeof w.chat>>;
type User = { id: string; role: 'admin' | 'agent' };

const MIN = 60_000;
const WED_10 = '2026-12-23T10:00:00+05:30';
let asha: User;
let ravi: User;
let boss: User;
let llm: LlmReader;
let llmCalls = 0;

const answer = (over: object = {}) => ({
  result: {
    source: 'llm' as const, language: 'en' as const, intents: ['reschedule' as const], day: { type: 'offset' as const, offsetDays: 1 },
    slot: 'evening' as const, rtoReason: 'none' as const, confidence: 'high' as const, ...over,
  },
  call: null,
});

async function user(name: string, role: User['role'] = 'agent'): Promise<User> {
  return { id: await q.saveOpsUser(w.db, { email: `${name.toLowerCase()}@x.test`, name, passwordHash: 'x', role, phoneAccess: true }), role };
}

beforeEach(async () => {
  llmCalls = 0;
  llm = async () => answer();
  w = await makeWorld({
    now: WED_10,
    llm: (masked, ctx) => {
      llmCalls++;
      return llm(masked, ctx);
    },
  });
  asha = await user('Asha');
  ravi = await user('Ravi');
  boss = await user('Meera', 'admin');
});
afterEach(async () => {
  expect(w.fake.limitBreaks).toEqual([]);
  await w.end();
});

const open = (o: Parameters<typeof w.chat>[0] = {}) => w.chat({ reason: 'CUSTOMER_NOT_REACHABLE', city: 'Delhi', language: 'en', ...o });
async function confirming(): Promise<Chat> {
  const c = await open();
  await c.say('tomorrow morning');
  expect((await c.conv()).state).toBe('confirming');
  return c;
}
const act = (c: Chat, who: User, body: Parameters<typeof w.engine.opsAction>[2], ms = 2000) =>
  w.engine.opsAction(c.conversationId, who, body, { deadlineAt: now().getTime() + ms });
const evening = { kind: 'reattempt', date: '2026-12-25', slot: 'evening' } as const;
const bookings = (c: Chat) => c.tms().timeline.filter((e) => e.event === 'REATTEMPT_SCHEDULED');
const senders = async (c: Chat) =>
  (await w.db<{ sender: string }>`select sender from messages where conversation_id = ${c.conversationId} order by seq`).map((m) => m.sender);
const botCount = async (c: Chat) => (await senders(c)).filter((s) => s === 'agent').length;
const events = (c: Chat, type: string) =>
  w.db<{ actor: string; ops_user_id: string | null; data: Record<string, unknown> }>`
    select actor, ops_user_id, data from shipment_events where conversation_id = ${c.conversationId} and type = ${type} order by id`;
const writeRows = () =>
  w.db<{ id: string; kind: string; status: string; attempts: number; body: Record<string, unknown> }>`
    select id, kind, status, attempts::int as attempts, body from tms_writes order by created_at, step`;
const row = async (c: Chat) =>
  (await w.db<{ next_action: string | null; draft: object; assigned_to: string | null }>`
    select next_action, draft, assigned_to from conversations where id = ${c.conversationId}`)[0]!;

describe('takeover', () => {
  it('S7: takeover while the LLM call is running: the reply is dropped, with a reply_dropped event', async () => {
    const c = await open();
    let started!: () => void;
    let finish!: () => void;
    const asked = new Promise<void>((r) => (started = r));
    const gate = new Promise<void>((r) => (finish = r));
    llm = async () => {
      started();
      await gate;
      return answer();
    };
    const turn = c.say('once the kids are back from school');
    await asked;
    await w.engine.takeOver(c.conversationId, asha);
    finish();

    expect(await turn).toEqual([]);
    expect(await senders(c)).toEqual(['agent', 'customer']);
    expect((await events(c, 'reply_dropped')).map((e) => e.data)).toEqual([{ reason: 'human_mode' }]);
    // Nothing of the dropped turn stays: no question the customer never saw, no timer, no write.
    expect(await c.proposal()).toBeUndefined();
    expect(await c.conv()).toMatchObject({ mode: 'human', state: 'opening_sent' });
    expect(await row(c)).toMatchObject({ next_action: null, assigned_to: asha.id });
    expect(await writeRows()).toEqual([]);
    expect(w.fake.writesTo('reattempt')).toEqual([]);
  });

  it('saves the customer message, asks no LLM, answers nothing, and a "yes" writes nothing', async () => {
    const c = await confirming();
    const before = await row(c);
    await w.engine.takeOver(c.conversationId, asha);
    const bots = await botCount(c);

    expect(await c.say('once the kids are back from school')).toEqual([]);
    expect(await c.say('yes')).toEqual([]);

    expect((await senders(c)).slice(-2)).toEqual(['customer', 'customer']);
    expect(await botCount(c)).toBe(bots);
    expect(llmCalls).toBe(0);
    expect(await events(c, 'message_received')).toHaveLength(3);
    expect(await c.conv()).toMatchObject({ mode: 'human', state: 'confirming' });
    expect((await row(c)).draft).toEqual(before.draft);
    expect(await writeRows()).toEqual([]);
    expect(w.fake.writesTo('reattempt')).toEqual([]);
  });

  it('clears the timer: no reminder and no hand-off while a person has the chat', async () => {
    const c = await open();
    await w.engine.takeOver(c.conversationId, asha);
    expect(w.scheduler.next()).toBeNull();
    jump(125 * MIN);
    await w.scheduler.start();
    expect(await senders(c)).toEqual(['agent']);
    expect((await c.conv()).state).toBe('opening_sent');
    expect(await events(c, 'human_took_over')).toMatchObject([{ actor: 'human', ops_user_id: asha.id }]);
  });

  it('STOP still works: one confirmation, the opt-out is sent, and the chat is closed for good', async () => {
    const c = await open();
    await w.engine.takeOver(c.conversationId, asha);
    expect(await c.say('STOP')).toEqual([render('stop.done', 'en')]);
    expect((await c.conv()).state).toBe('opted_out');
    expect(c.tms().opted_out).toBe(true);
    // Hand-back frees the chat, but an opt-out is a fact too, and it is final.
    expect(await w.engine.handBack(c.conversationId, asha)).toEqual({ state: 'opted_out' });
    await expect(w.engine.takeOver(c.conversationId, ravi)).rejects.toMatchObject({ code: 'opted_out' });
  });

  it('the first click wins; the same person may click twice; a finished opt-out is refused', async () => {
    const c = await open();
    await w.engine.takeOver(c.conversationId, asha);
    await w.engine.takeOver(c.conversationId, asha);
    await expect(w.engine.takeOver(c.conversationId, ravi)).rejects.toMatchObject({ code: 'already_taken', message: expect.stringContaining('Asha') });
    expect(await events(c, 'human_took_over')).toHaveLength(1);
  });
});

describe('a write the customer accepted before the takeover', () => {
  it('still finishes when the takeover comes while the TMS call is running; the bot says nothing', async () => {
    const c = await confirming();
    const bots = await botCount(c);
    w.fake.onWrite = () => w.engine.takeOver(c.conversationId, asha);
    expect(await c.say('yes')).toEqual([]);

    expect(bookings(c)).toHaveLength(1);
    expect(await writeRows()).toMatchObject([{ kind: 'reattempt', status: 'confirmed' }]);
    expect(await c.conv()).toMatchObject({ mode: 'human', state: 'resolved', outcome: 'reattempt' });
    expect(await botCount(c)).toBe(bots);
    expect((await events(c, 'reply_dropped')).map((e) => e.data)).toEqual([{ reason: 'human_mode' }]);
  });

  it('still finishes in the background, with the same key, and the bot says nothing', async () => {
    const c = await confirming();
    w.fake.failBefore(999);
    expect(await c.say('yes')).toEqual([render('write.noted', 'en')]);
    await w.engine.takeOver(c.conversationId, asha);
    const bots = await botCount(c);
    w.fake.clearFaults();
    await w.drain();

    expect(bookings(c)).toHaveLength(1);
    const [write] = await writeRows();
    expect(write).toMatchObject({ status: 'confirmed' });
    expect(new Set(w.fake.writesTo('reattempt').map((r) => r.idem))).toEqual(new Set([write!.id]));
    expect(await c.conv()).toMatchObject({ mode: 'human', state: 'resolved', outcome: 'reattempt' });
    expect(await botCount(c)).toBe(bots);
  });

  it('cannot be cancelled by an ops action: that is refused until the write is final', async () => {
    const c = await confirming();
    w.fake.failBefore(999);
    await c.say('yes');
    await w.engine.takeOver(c.conversationId, asha);
    await expect(act(c, asha, { ...evening, replace: true })).rejects.toMatchObject({ code: 'write_in_progress' });
    // The same for a write that was never sent.
    await w.db`update tms_writes set status = 'queued', attempts = 0`;
    await expect(act(c, asha, { ...evening, replace: true })).rejects.toMatchObject({ code: 'write_in_progress' });
    // And whatever state the chat is in, for example when the write came from an older chat.
    await w.db`update conversations set state = 'collecting' where id = ${c.conversationId}`;
    await expect(act(c, asha, { ...evening, replace: true })).rejects.toMatchObject({ code: 'write_in_progress' });
    expect(await writeRows()).toMatchObject([{ status: 'queued' }]);
    w.fake.clearFaults();
    await w.drain();
    expect(c.tms().next_attempt).toEqual({ date: '2026-12-24', slot: 'morning' });
  });

  it('a "yes" that arrives after the takeover is not accepted, whatever the bot was doing', async () => {
    const c = await confirming();
    const proposal = (await c.proposal())!;
    const [msg] = await w.db<{ id: string }>`select id::text as id from messages where conversation_id = ${c.conversationId} order by seq desc limit 1`;
    await w.engine.takeOver(c.conversationId, asha);
    expect(await w.writes.acceptYes({ conversationId: c.conversationId, proposalId: proposal.id, messageId: msg!.id })).toEqual({ verdict: 'human_mode' });
    expect(await writeRows()).toEqual([]);
  });
});

describe('hand-back', () => {
  it('nothing done: collecting with an empty draft; the bot sends nothing and sets no timer, then answers the next message', async () => {
    const c = await confirming();
    await w.engine.takeOver(c.conversationId, asha);
    const before = await senders(c);
    expect(await w.engine.handBack(c.conversationId, asha)).toEqual({ state: 'collecting' });

    expect(await c.conv()).toMatchObject({ mode: 'agent', state: 'collecting' });
    expect(await row(c)).toEqual({ next_action: null, draft: {}, assigned_to: null });
    expect(await c.proposal()).toBeUndefined();
    jump(125 * MIN);
    await w.scheduler.start();
    expect(await senders(c)).toEqual(before);
    expect(await events(c, 'human_handed_back')).toMatchObject([{ actor: 'human', ops_user_id: asha.id }]);

    // The old question is gone, so this "yes" books nothing.
    await c.say('yes');
    expect(await writeRows()).toEqual([]);
    expect(await c.say('tomorrow evening')).toHaveLength(1);
    expect((await c.conv()).state).toBe('confirming');
  });

  it('a confirmed outcome: resolved, and the bot sends nothing', async () => {
    const c = await open();
    await w.engine.takeOver(c.conversationId, asha);
    expect(await act(c, asha, evening)).toMatchObject({ status: 'confirmed' });
    expect(await w.engine.handBack(c.conversationId, asha)).toEqual({ state: 'resolved' });
    expect(await c.conv()).toMatchObject({ mode: 'agent', state: 'resolved', outcome: 'reattempt' });
    expect(await senders(c)).toEqual(['agent']);
    expect(w.scheduler.next()).toBeNull();
  });

  it('a pending write: write_pending; the hand-back sends nothing, and the customer hears the result when the TMS confirms', async () => {
    const c = await confirming();
    w.fake.failBefore(999);
    await c.say('yes');
    await w.engine.takeOver(c.conversationId, asha);
    const before = await senders(c);
    expect(await w.engine.handBack(c.conversationId, asha)).toEqual({ state: 'write_pending' });
    expect(await senders(c)).toEqual(before);

    // Section 5.2, row 23: the answer to the customer's own "yes".
    w.fake.clearFaults();
    await w.drain();
    expect(bookings(c)).toHaveLength(1);
    expect(await c.conv()).toMatchObject({ state: 'resolved', outcome: 'reattempt' });
    expect(await senders(c)).toEqual([...before, 'agent']);
  });

  it('a chat a newer test-hook chat replaced stays closed: no message, no write, and the hand-back only frees it', async () => {
    const c = await open();
    await c.say('tomorrow morning');
    await w.engine.takeOver(c.conversationId, asha);
    const [ids] = await w.db<{ ndr_id: string }>`select ndr_id from conversations where id = ${c.conversationId}`;
    const newer = await w.engine.startForHook({ tenantId: w.tenantId, shipmentId: c.shipmentId, ndrId: ids!.ndr_id, ndrClosed: false });
    expect(newer.conversationId).not.toBe(c.conversationId);
    await expect(act(c, asha, evening)).rejects.toMatchObject({ code: 'conversation_superseded' });
    expect(await w.engine.handBack(c.conversationId, asha)).toEqual({ state: 'closed' });
    expect(await c.conv()).toMatchObject({ mode: 'agent', state: 'closed', close_reason: 'superseded' });
    await expect(w.engine.takeOver(c.conversationId, asha)).rejects.toMatchObject({ code: 'conversation_superseded' });
  });

  it('only the person who holds the chat, or an admin, may hand it back', async () => {
    const c = await open();
    await expect(w.engine.handBack(c.conversationId, asha)).rejects.toMatchObject({ code: 'wrong_state' });
    await w.engine.takeOver(c.conversationId, asha);
    await expect(w.engine.handBack(c.conversationId, ravi)).rejects.toMatchObject({ code: 'not_allowed' });
    expect(await w.engine.handBack(c.conversationId, boss)).toEqual({ state: 'collecting' });
  });
});

describe('ops writes use the bot\'s outbox', () => {
  it('a lost response: two requests with the same key, one booking, one row with origin human', async () => {
    const c = await open();
    await w.engine.takeOver(c.conversationId, asha);
    w.fake.loseResponse(1, 'reattempt');
    const res = await act(c, asha, { ...evening, note: 'Agreed on phone' });
    const rows = await writeRows();
    expect(res).toEqual({ write_ids: [rows[0]!.id], status: 'confirmed' });
    expect(rows).toHaveLength(1);
    expect(w.fake.writesTo('reattempt').map((r) => r.idem)).toEqual([rows[0]!.id, rows[0]!.id]);
    expect(bookings(c)).toHaveLength(1);
    expect(rows[0]!.body).toEqual({ date: '2026-12-25', slot: 'evening', note: 'Agreed on phone' });
    const [p] = await w.db`select origin, status, accepted_message_id from proposals`;
    expect(p).toEqual({ origin: 'human', status: 'accepted', accepted_message_id: null });
    expect(await events(c, 'proposal_made')).toMatchObject([{ actor: 'human', ops_user_id: asha.id }]);
    expect(await events(c, 'customer_confirmed')).toEqual([]);
    expect(await senders(c)).toEqual(['agent']);
  });

  it('a TMS that fails: "unknown" now, the background retries finish it, and the chat follows without a message', async () => {
    const c = await open();
    await w.engine.takeOver(c.conversationId, asha);
    w.fake.failBefore(999);
    expect(await act(c, asha, evening)).toMatchObject({ status: 'unknown' });
    expect((await c.conv()).state).toBe('write_pending');
    w.fake.clearFaults();
    await w.drain();
    expect(bookings(c)).toHaveLength(1);
    expect(await c.conv()).toMatchObject({ mode: 'human', state: 'resolved', outcome: 'reattempt' });
    expect(await senders(c)).toEqual(['agent']);
  });

  it('two actions at the same moment: one booking, the other is refused', async () => {
    const c = await open();
    await w.engine.takeOver(c.conversationId, asha);
    const results = await Promise.allSettled([act(c, asha, evening), act(c, asha, { ...evening, slot: 'morning' })]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.find((r) => r.status === 'rejected')).toMatchObject({ reason: { code: 'write_in_progress' } });
    expect(bookings(c)).toHaveLength(1);
  });

  it('works from any state a person can hold: a chat nobody answered, a finished one, and one in the ops queue', async () => {
    for (const state of ['reminded', 'collecting', 'needs_human', 'resolved', 'closed']) {
      const c = await open();
      await w.db`update conversations set state = ${state} where id = ${c.conversationId}`;
      await w.engine.takeOver(c.conversationId, asha);
      expect(await act(c, asha, evening)).toMatchObject({ status: 'confirmed' });
      expect((await c.conv()).state).toBe('resolved');
      expect(bookings(c)).toHaveLength(1);
    }
  });

  it('the TMS refuses: the chat goes to needs_human, and the same person can try again', async () => {
    const c = await open();
    await w.engine.takeOver(c.conversationId, asha);
    w.fake.reject('reattempt', 'BAD_DATE');
    expect(await act(c, asha, evening)).toMatchObject({ status: 'rejected' });
    expect(await c.conv()).toMatchObject({ mode: 'human', state: 'needs_human', handoff_reason: 'write_failed' });
    expect(await act(c, asha, evening)).toMatchObject({ status: 'confirmed' });
    expect(bookings(c)).toHaveLength(1);
  });

  it('STOP while an ops write is running: the booking finishes, one confirmation, nothing after', async () => {
    const c = await open();
    await w.engine.takeOver(c.conversationId, asha);
    let stop: Promise<string[]> | undefined;
    w.fake.onWrite = (_n, kind) => {
      if (kind === 'reattempt') stop ??= c.say('STOP');
    };
    await act(c, asha, evening);
    expect(await stop).toEqual([render('stop.done', 'en')]);
    expect((await c.conv()).state).toBe('opted_out');
    expect(c.tms().opted_out).toBe(true);
    await expect(act(c, asha, evening)).rejects.toMatchObject({ code: 'opted_out' });
  });
});

describe('the counter of possible address leaks (section 7.3)', () => {
  it('a message whose address only the LLM noticed is marked on the timeline, without its text', async () => {
    llm = async () => answer({ addressPresent: true });
    const c = await open();
    await c.say('deliver it where my sister lives');
    expect(await q.possibleAddressLeaks(w.db)).toBe(1);
    expect(JSON.stringify(await events(c, 'message_read'))).not.toContain('sister');
    llm = async () => answer();
    await c.say('hmm let me think about when I am back from my trip');
    expect(await q.possibleAddressLeaks(w.db)).toBe(1);
  });
});
