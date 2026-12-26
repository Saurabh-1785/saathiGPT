// The rules in section 4.2 are enforced by the database itself, so a bug in the code cannot break them.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../src/db/client.ts';
import { migrate } from '../src/db/migrate.ts';
import * as q from '../src/db/queries.ts';
import { testDb } from './pglite.ts';

let db: Db;

async function setup() {
  const tenantId = await q.insertTenant(db, { kind: 'own', name: 'ndr-rescue', apiKeyHash: 'h1', apiKeyEnc: 'e1' });
  await q.upsertBrand(db, { key: 'boat', name: 'boAt', autoContact: true });
  const shipmentId = await q.insertShipment(db, {
    tenantId, awb: 'DLVTEST000001', brandKey: 'boat', customerName: 'Test Customer',
    line1: 'Flat 1, Test Road', city: 'Mumbai', pincode: '400001', codAmount: 499,
  });
  const ndrId = await q.insertNdr(db, {
    tenantId, shipmentId, ndrId: 'NDRTEST1', reasonCode: 'CUSTOMER_NOT_REACHABLE',
    attemptedAt: new Date('2026-12-22T10:00:00Z'), source: 'poll',
  });
  const conversationId = await q.insertConversation(db, {
    tenantId, shipmentId, ndrId: ndrId!, source: 'live', chatToken: 'token-1', state: 'confirming', replyLanguage: 'en',
  });
  return { tenantId, shipmentId, conversationId };
}

async function yesTo(conversationId: string, actions: q.Action[]) {
  const proposalId = await q.insertProposal(db, { conversationId, actions, confirmText: 'Shall I book it?', origin: 'agent' });
  const message = await q.insertMessage(db, { conversationId, sender: 'customer', body: 'yes', bodyMasked: 'yes' });
  return { proposalId, messageId: message.id };
}

const reattempt: q.Action = { kind: 'reattempt', body: { date: '2026-12-24', slot: 'evening', note: 'Booked by customer on chat' } };

beforeEach(async () => {
  db = await testDb();
});

afterEach(async () => {
  await db.end();
});

describe('migrations', () => {
  it('run once, and a second run applies nothing', async () => {
    expect(await migrate(db, 'migrations')).toEqual([]);
    const rows = await db`select name from schema_migrations`;
    expect(rows.map((r) => r.name)).toEqual(['0001_init.sql', '0002_background_tries.sql', '0003_ndr_first_import.sql', '0004_ops_phone_access.sql', '0005_handed_off_at.sql', '0006_opted_out_outcome.sql', '0007_demo_claimed_at.sql']);
  });
});

describe('the database blocks', () => {
  it('a second "yes" to the same question', async () => {
    const { conversationId } = await setup();
    const { proposalId, messageId } = await yesTo(conversationId, [reattempt]);

    const first = await q.acceptProposal(db, { conversationId, proposalId, messageId });
    const second = await q.acceptProposal(db, { conversationId, proposalId, messageId });

    expect(first).toHaveLength(1);
    expect(second).toEqual([]);
    expect(await db`select id from tms_writes`).toHaveLength(1);
  });

  it('a second write row for the same "yes", even if code tries', async () => {
    const { conversationId } = await setup();
    const { proposalId, messageId } = await yesTo(conversationId, [reattempt]);
    const [write] = await q.acceptProposal(db, { conversationId, proposalId, messageId });

    await expect(
      db`insert into tms_writes (tenant_id, shipment_id, conversation_id, proposal_id, kind, body, body_hash)
         select tenant_id, shipment_id, conversation_id, proposal_id, kind, body, body_hash from tms_writes where id = ${write!.id}`,
    ).rejects.toThrow(/one_write_per_yes/);
  });

  it('a second write in flight for one shipment', async () => {
    const { conversationId } = await setup();
    const one = await yesTo(conversationId, [reattempt]);
    const [w1] = await q.acceptProposal(db, { conversationId, ...one });
    const two = await yesTo(conversationId, [{ kind: 'rto', body: { reason: 'Customer does not want it' } }]);
    const [w2] = await q.acceptProposal(db, { conversationId, ...two });

    await q.markWriteSending(db, w1!.id, 1);
    await expect(q.markWriteSending(db, w2!.id, 1)).rejects.toThrow(/one_write_in_flight/);
  });

  it('an opt-out may be in flight next to another write', async () => {
    const { tenantId, shipmentId, conversationId } = await setup();
    const one = await yesTo(conversationId, [reattempt]);
    const [w1] = await q.acceptProposal(db, { conversationId, ...one });
    const optOutId = await q.insertOptOutWrite(db, { tenantId, shipmentId, conversationId });

    await q.markWriteSending(db, w1!.id, 1);
    await expect(q.markWriteSending(db, optOutId, 1)).resolves.toBeUndefined();
  });

  it('cancelling a write that was sent', async () => {
    const { conversationId } = await setup();
    const { proposalId, messageId } = await yesTo(conversationId, [reattempt]);
    const [write] = await q.acceptProposal(db, { conversationId, proposalId, messageId });
    await q.markWriteSending(db, write!.id, 1);

    await expect(q.cancelWrite(db, write!.id)).rejects.toThrow(/tms_writes_check1/);
  });

  it('but allows cancelling a write that was never sent', async () => {
    const { conversationId } = await setup();
    const { proposalId, messageId } = await yesTo(conversationId, [reattempt]);
    const [write] = await q.acceptProposal(db, { conversationId, proposalId, messageId });

    await q.cancelWrite(db, write!.id);
    const [row] = await db`select status from tms_writes where id = ${write!.id}`;
    expect(row!.status).toBe('cancelled');
  });

  it('editing or deleting the timeline', async () => {
    const { tenantId, shipmentId } = await setup();
    await q.insertEvent(db, { tenantId, shipmentId, type: 'ndr_received', actor: 'tms', data: { reason: 'CUSTOMER_NOT_REACHABLE' } });

    await expect(db`update shipment_events set type = 'changed'`).rejects.toThrow(/append-only/);
    await expect(db`delete from shipment_events`).rejects.toThrow(/append-only/);
  });
});

describe('accepting a "yes"', () => {
  it('makes one write per action, in order, with a frozen body, and moves the chat to writing', async () => {
    const { conversationId } = await setup();
    const address: q.Action = { kind: 'address', body: { line1: 'Flat 2', landmark: '', city: 'Mumbai', pincode: '400002' } };
    const { proposalId, messageId } = await yesTo(conversationId, [address, reattempt]);

    const writes = await q.acceptProposal(db, { conversationId, proposalId, messageId });

    expect(writes.map((w) => [w.kind, w.step, w.status])).toEqual([['address', 1, 'queued'], ['reattempt', 2, 'queued']]);
    expect(writes[1]!.body).toEqual(reattempt.body);
    const [conv] = await db`select state from conversations where id = ${conversationId}`;
    expect(conv!.state).toBe('writing');
    const events = await db`select type from shipment_events`;
    expect(events.map((e) => e.type)).toEqual(['customer_confirmed']);
  });
});
