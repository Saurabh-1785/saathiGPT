// Every SQL statement of the app, one function each (except metrics.sql).
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { now } from '../clock.ts';
import type { LlmCall } from '../llm/client.ts';
import type { Db } from './client.ts';

export type WriteKind = 'reattempt' | 'address' | 'prepaid' | 'rto' | 'opt_out';
export type Action = { kind: Exclude<WriteKind, 'opt_out'>; body: Record<string, unknown> };

export type WriteRow = {
  id: string;
  shipment_id: string;
  kind: WriteKind;
  step: number;
  body: Record<string, unknown>;
  status: string;
  attempts: number;
};

// JSON goes in as text and is cast in SQL (`::text::jsonb`), so postgres.js does not encode it twice.
const json = (v: unknown) => JSON.stringify(v);

export function bodyHash(body: unknown): string {
  return createHash('sha256').update(json(body)).digest('hex');
}

// ---------- setup rows ----------

export async function insertTenant(
  db: Db,
  t: { kind: 'own' | 'eval'; name: string; apiKeyHash: string; apiKeyEnc: string },
): Promise<string> {
  const [row] = await db<{ id: string }>`
    insert into tenants (kind, name, api_key_hash, api_key_enc)
    values (${t.kind}, ${t.name}, ${t.apiKeyHash}, ${t.apiKeyEnc})
    returning id`;
  return row!.id;
}

// The tenant of a TMS key, added when the key is new. `do nothing` also covers a second own tenant,
// which the database refuses (one_own_tenant); then no id comes back.
export async function ensureTenant(
  db: Db,
  t: { kind: 'own' | 'eval'; name: string; apiKeyHash: string; apiKeyEnc: string },
): Promise<string | undefined> {
  await db`
    insert into tenants (kind, name, api_key_hash, api_key_enc)
    values (${t.kind}, ${t.name}, ${t.apiKeyHash}, ${t.apiKeyEnc})
    on conflict do nothing`;
  const [row] = await db<{ id: string }>`select id from tenants where api_key_hash = ${t.apiKeyHash}`;
  return row?.id;
}

export async function tenantKey(db: Db, tenantId: string): Promise<string | undefined> {
  const [row] = await db<{ api_key_enc: string }>`select api_key_enc from tenants where id = ${tenantId}`;
  return row?.api_key_enc;
}

export async function upsertBrand(db: Db, b: { key: string; name: string; autoContact: boolean }): Promise<void> {
  await db`
    insert into brands (key, name, auto_contact) values (${b.key}, ${b.name}, ${b.autoContact})
    on conflict (key) do nothing`;
}

export async function insertShipment(
  db: Db,
  s: {
    tenantId: string; awb: string; brandKey: string; customerName: string;
    line1: string; landmark?: string | null; city: string; pincode: string;
    phoneEnc?: string | null; phoneHash?: string | null; phoneMasked?: string | null;
    preferredLanguage?: string | null; itemName?: string | null; codAmount?: number | null; paymentMode?: string;
  },
): Promise<string> {
  const [row] = await db<{ id: string }>`
    insert into shipments (tenant_id, awb, brand_key, customer_name, phone_enc, phone_hash, phone_masked,
      preferred_language, line1, landmark, city, pincode, item_name, cod_amount, payment_mode)
    values (${s.tenantId}, ${s.awb}, ${s.brandKey}, ${s.customerName}, ${s.phoneEnc ?? null}, ${s.phoneHash ?? null},
      ${s.phoneMasked ?? null}, ${s.preferredLanguage ?? null}, ${s.line1}, ${s.landmark ?? null}, ${s.city},
      ${s.pincode}, ${s.itemName ?? null}, ${s.codAmount ?? null}, ${s.paymentMode ?? 'COD'})
    returning id`;
  return row!.id;
}

// Returns null when this NDR is already saved (webhook and polling may both deliver it).
export async function insertNdr(
  db: Db,
  n: {
    tenantId: string; shipmentId: string; ndrId: string; reasonCode: string; courierRemark?: string | null;
    attemptNo?: number; attemptedAt: Date; tmsStatus?: 'open' | 'closed'; source: 'poll' | 'webhook' | 'eval' | 'demo';
    firstImport?: boolean;
  },
): Promise<string | null> {
  const [row] = await db<{ id: string }>`
    insert into ndrs (tenant_id, shipment_id, ndr_id, reason_code, courier_remark, attempt_no, attempted_at, tms_status, source, first_import)
    values (${n.tenantId}, ${n.shipmentId}, ${n.ndrId}, ${n.reasonCode}, ${n.courierRemark ?? null}, ${n.attemptNo ?? 1},
      ${n.attemptedAt}, ${n.tmsStatus ?? 'open'}, ${n.source}, ${n.firstImport ?? false})
    on conflict (tenant_id, ndr_id) do nothing
    returning id`;
  return row?.id ?? null;
}

export async function insertConversation(
  db: Db,
  c: {
    tenantId: string; shipmentId: string; ndrId: string; source: 'live' | 'eval' | 'demo';
    chatToken: string; state: string; replyLanguage: string;
  },
): Promise<string> {
  const [row] = await db<{ id: string }>`
    insert into conversations (tenant_id, shipment_id, ndr_id, source, chat_token, state, reply_language)
    values (${c.tenantId}, ${c.shipmentId}, ${c.ndrId}, ${c.source}, ${c.chatToken}, ${c.state}, ${c.replyLanguage})
    returning id`;
  return row!.id;
}

// ---------- messages and proposals ----------

export async function insertMessage(
  db: Db,
  m: {
    conversationId: string; sender: 'customer' | 'agent' | 'human'; body: string; bodyMasked: string;
    templateKey?: string | null; hasAddress?: boolean; clientMsgId?: string | null; opsUserId?: string | null;
  },
): Promise<{ id: string; seq: number }> {
  return db.begin(async (tx) => {
    const [conv] = await tx<{ last_seq: number }>`
      update conversations set last_seq = last_seq + 1, updated_at = now()
      where id = ${m.conversationId} returning last_seq`;
    const seq = conv!.last_seq;
    const [row] = await tx<{ id: string }>`
      insert into messages (conversation_id, seq, sender, template_key, body, body_masked, has_address, client_msg_id, ops_user_id)
      values (${m.conversationId}, ${seq}, ${m.sender}, ${m.templateKey ?? null}, ${m.body}, ${m.bodyMasked},
        ${m.hasAddress ?? false}, ${m.clientMsgId ?? null}, ${m.opsUserId ?? null})
      returning id::text as id`;
    return { id: row!.id, seq };
  });
}

export async function insertProposal(
  db: Db,
  p: { conversationId: string; actions: Action[]; confirmText: string; origin: 'agent' | 'human' },
): Promise<string> {
  const [row] = await db<{ id: string }>`
    insert into proposals (conversation_id, actions, confirm_text, origin)
    values (${p.conversationId}, ${json(p.actions)}::text::jsonb, ${p.confirmText}, ${p.origin})
    returning id`;
  return row!.id;
}

// Section 4.7. One transaction: accept the open proposal, create one write per action, move the
// chat to `writing`. A proposal that is no longer open creates nothing and returns [].
// `kinds` limits which actions become writes (the rest repeat an earlier result); default all.
export async function acceptProposal(
  db: Db,
  // From the customer: the message with the "yes". From the console: the user, and no message.
  a: { conversationId: string; proposalId: string } & ({ messageId: string } | { opsUserId: string }),
  kinds?: string[],
): Promise<WriteRow[]> {
  const messageId = 'messageId' in a ? a.messageId : null;
  const by = 'opsUserId' in a
    ? { type: 'proposal_made', actor: 'human' as const, opsUserId: a.opsUserId }
    : { type: 'customer_confirmed', actor: 'customer' as const };
  return db.begin(async (tx) => {
    const [conv] = await tx<{ tenant_id: string; shipment_id: string }>`
      select tenant_id, shipment_id from conversations where id = ${a.conversationId} for update`;
    const [proposal] = await tx<{ actions: Action[] }>`
      update proposals set status = 'accepted', decided_at = now(), accepted_message_id = ${messageId}
      where id = ${a.proposalId} and conversation_id = ${a.conversationId} and status = 'open'
      returning actions`;
    if (!conv || !proposal) return [];

    const writes: WriteRow[] = [];
    for (const [i, action] of proposal.actions.entries()) {
      if (kinds && !kinds.includes(action.kind)) continue;
      const [w] = await tx<WriteRow>`
        insert into tms_writes (tenant_id, shipment_id, conversation_id, proposal_id, kind, step, body, body_hash)
        values (${conv.tenant_id}, ${conv.shipment_id}, ${a.conversationId}, ${a.proposalId}, ${action.kind}, ${i + 1},
          ${json(action.body)}::text::jsonb, ${bodyHash(action.body)})
        returning id, shipment_id, kind, step, body, status, attempts`;
      writes.push(w!);
    }
    if (writes.length) await tx`update conversations set state = 'writing', updated_at = now() where id = ${a.conversationId}`;
    await insertEvent(tx, {
      tenantId: conv.tenant_id, shipmentId: conv.shipment_id, conversationId: a.conversationId,
      ...by, data: { proposal_id: a.proposalId, kinds: proposal.actions.map((x) => x.kind) },
    });
    return writes;
  });
}

// ---------- the outbox ----------

export async function insertOptOutWrite(
  db: Db,
  o: { tenantId: string; shipmentId: string; conversationId: string | null },
): Promise<string> {
  const [row] = await db<{ id: string }>`
    insert into tms_writes (tenant_id, shipment_id, conversation_id, kind, body, body_hash)
    values (${o.tenantId}, ${o.shipmentId}, ${o.conversationId}, 'opt_out', '{}'::jsonb, ${bodyHash({})})
    returning id`;
  return row!.id;
}

// `checkAt`: when the scheduler should look at the row if this copy never saves the result.
export async function markWriteSending(db: Db, writeId: string, fence: number | null, checkAt: Date | null = null): Promise<void> {
  await db`
    update tms_writes
    set status = 'sending', attempts = attempts + 1, lock_fence = ${fence}, first_sent_at = coalesce(first_sent_at, ${now()}),
      next_attempt_at = coalesce(${checkAt}, next_attempt_at)
    where id = ${writeId}`;
}

export async function cancelWrite(db: Db, writeId: string): Promise<void> {
  await db`update tms_writes set status = 'cancelled', finished_at = now() where id = ${writeId}`;
}

export type OutboxRow = WriteRow & {
  tenant_id: string;
  conversation_id: string | null;
  proposal_id: string | null;
  awb: string;
  customer_name: string;
  first_sent_at: Date | null;
  last_error: string | null;
  next_attempt_at: Date | null;
  background_tries: number;
};

export async function getWrite(db: Db, writeId: string): Promise<OutboxRow | undefined> {
  const [row] = await db<OutboxRow>`
    select w.id, w.tenant_id, w.shipment_id, w.conversation_id, w.proposal_id, w.kind, w.step, w.body, w.status,
      w.attempts, w.first_sent_at, w.last_error, w.next_attempt_at, w.background_tries::int as background_tries, s.awb, s.customer_name
    from tms_writes w join shipments s on s.id = w.shipment_id
    where w.id = ${writeId}`;
  return row;
}

export async function shipmentWrites(db: Db, shipmentId: string) {
  return db<{ id: string; kind: WriteKind; body: Record<string, unknown>; status: string; attempts: number; finished_at: Date | null; created_at: Date }>`
    select id, kind, body, status, attempts, finished_at, created_at
    from tms_writes where shipment_id = ${shipmentId} order by created_at, step`;
}

// Saves the outcome of one try. With a lease, only the current holder may save (section 4.6),
// and the shipment row is locked so a new "yes" cannot slip in while a write turns needs_human.
export async function saveWriteResult(
  db: Db,
  r: {
    writeId: string;
    lease: { holder: string; fence: number } | null;
    status: 'queued' | 'unknown' | 'confirmed' | 'rejected' | 'needs_human';
    confirmedBy?: 'response' | 'retry' | 'readback' | null;
    lastHttp?: number | null;
    lastError?: string | null;
    tmsResponse?: unknown;
    nextAttemptAt?: Date | null;
    undoAttempt?: boolean;
    backgroundTries?: number;
  },
): Promise<boolean> {
  const final = ['confirmed', 'rejected', 'needs_human'].includes(r.status);
  const undo = r.undoAttempt ? 1 : 0;
  const tries = r.backgroundTries ?? null;
  const response = r.tmsResponse === undefined ? null : json(r.tmsResponse);
  return db.begin(async (tx) => {
    await tx`select 1 from shipments s join tms_writes w on w.shipment_id = s.id where w.id = ${r.writeId} for update of s`;
    const rows = r.lease
      ? await tx`
          update tms_writes w set status = ${r.status}, confirmed_by = ${r.confirmedBy ?? null},
            last_http = coalesce(${r.lastHttp ?? null}::int, w.last_http), last_error = coalesce(${r.lastError ?? null}::text, w.last_error),
            tms_response = coalesce(${response}::text::jsonb, w.tms_response), next_attempt_at = ${r.nextAttemptAt ?? null},
            attempts = w.attempts - ${undo}, background_tries = coalesce(${tries}::int, w.background_tries),
            finished_at = case when ${final} then now() else null end
          from shipment_locks l
          where w.id = ${r.writeId} and l.shipment_id = w.shipment_id and l.holder = ${r.lease.holder} and l.fence = ${r.lease.fence}
          returning w.id`
      : await tx`
          update tms_writes w set status = ${r.status}, confirmed_by = ${r.confirmedBy ?? null},
            last_http = coalesce(${r.lastHttp ?? null}::int, w.last_http), last_error = coalesce(${r.lastError ?? null}::text, w.last_error),
            tms_response = coalesce(${response}::text::jsonb, w.tms_response), next_attempt_at = ${r.nextAttemptAt ?? null},
            attempts = w.attempts - ${undo}, background_tries = coalesce(${tries}::int, w.background_tries),
            finished_at = case when ${final} then now() else null end
          where w.id = ${r.writeId}
          returning w.id`;
    return rows.length === 1;
  });
}

// Keeps our copy of the shipment in step with what the TMS confirmed.
export async function updateShipmentFromTms(
  db: Db,
  shipmentId: string,
  kind: WriteKind,
  body: Record<string, unknown>,
  tms: { status?: string; payment_mode?: string },
): Promise<void> {
  await db`update shipments set tms_status = coalesce(${tms.status ?? null}::text, tms_status),
    payment_mode = coalesce(${tms.payment_mode ?? null}::text, payment_mode), updated_at = now() where id = ${shipmentId}`;
  if (kind === 'reattempt') {
    await db`update shipments set booked_date = ${String(body.date)}::date, booked_slot = ${String(body.slot)} where id = ${shipmentId}`;
  }
  if (kind === 'address') {
    await db`update shipments set line1 = ${String(body.line1)}, landmark = ${body.landmark ? String(body.landmark) : null},
      pincode = ${String(body.pincode)} where id = ${shipmentId}`;
  }
}

// ---------- locks (section 4.6) ----------

// One row back means we hold the lock; null means someone else does.
export async function takeLease(db: Db, shipmentId: string, holder: string): Promise<number | null> {
  const [row] = await db<{ fence: number }>`
    insert into shipment_locks (shipment_id, holder, expires_at)
    values (${shipmentId}, ${holder}, now() + interval '20 seconds')
    on conflict (shipment_id) do update
      set holder = excluded.holder, fence = shipment_locks.fence + 1, expires_at = excluded.expires_at
      where shipment_locks.expires_at < now()
    returning fence::int as fence`;
  return row?.fence ?? null;
}

export async function renewLease(db: Db, shipmentId: string, holder: string, fence: number): Promise<boolean> {
  const rows = await db`
    update shipment_locks set expires_at = now() + interval '20 seconds'
    where shipment_id = ${shipmentId} and holder = ${holder} and fence = ${fence} returning 1`;
  return rows.length === 1;
}

export async function releaseLease(db: Db, shipmentId: string, holder: string, fence: number): Promise<void> {
  await db`update shipment_locks set expires_at = now() where shipment_id = ${shipmentId} and holder = ${holder} and fence = ${fence}`;
}

export async function leaseExpired(db: Db, shipmentId: string): Promise<boolean> {
  const [row] = await db<{ held: boolean }>`select expires_at >= now() as held from shipment_locks where shipment_id = ${shipmentId}`;
  return !row?.held;
}

// ---------- the scheduler's due lists (section 3.4, 5.3 and 5.4) ----------

export async function dueTimers(db: Db): Promise<{ id: string; at: Date }[]> {
  return db<{ id: string; at: Date }>`
    select id, next_action_at as at from conversations where next_action is not null order by next_action_at`;
}

// Every open write. `at` is null for a write that was never given a time, such as a later step.
export async function openWrites(db: Db): Promise<{ id: string; tenant_id: string; at: Date | null }[]> {
  return db<{ id: string; tenant_id: string; at: Date | null }>`
    select id, tenant_id, next_attempt_at as at from tms_writes where status in ('queued','sending','unknown') order by next_attempt_at nulls first`;
}

// Writes that may have reached the TMS and were first sent before `before` (section 3.3, after a restart).
// Not the opt-outs: those are sent again when they are due, however old they are.
export async function oldUnclearWrites(db: Db, before: Date): Promise<{ id: string; tenant_id: string }[]> {
  return db<{ id: string; tenant_id: string }>`
    select id, tenant_id from tms_writes where status in ('sending','unknown') and kind <> 'opt_out' and first_sent_at < ${before} order by first_sent_at`;
}

// Opt-outs that an app version before 26 December gave up after its last try. One that the TMS clearly
// refused stays with a person.
export async function reopenOptOuts(db: Db, at: Date): Promise<void> {
  await db`
    update tms_writes set status = 'unknown', next_attempt_at = ${at}, finished_at = null
    where kind = 'opt_out' and status = 'needs_human' and coalesce(last_http, 0) not in (400, 404, 422)`;
}

// What the customer accepted for this shipment and the TMS has not settled yet, in the order it is sent.
export async function unsettledWrites(db: Db, shipmentId: string): Promise<string[]> {
  const rows = await db<{ id: string }>`
    select id from tms_writes where shipment_id = ${shipmentId} and kind <> 'opt_out' and status in ('queued','sending','unknown')
    order by created_at, step`;
  return rows.map((r) => r.id);
}

// Claims a due write for this app copy until `until`. Only one copy gets the row back.
// `force` claims it whatever its time, for the read-back after a restart.
export async function claimWrite(db: Db, writeId: string, at: Date, until: Date, force: boolean): Promise<boolean> {
  const rows = await db`
    update tms_writes set next_attempt_at = ${until}
    where id = ${writeId} and status in ('queued','sending','unknown')
      and (${force} or next_attempt_at is null or next_attempt_at <= ${at})
    returning 1`;
  return rows.length === 1;
}

export async function setNextAttempt(db: Db, writeId: string, at: Date | null): Promise<void> {
  await db`update tms_writes set next_attempt_at = ${at} where id = ${writeId} and status in ('queued','sending','unknown')`;
}

// Section 5.3, row 8: a `sending` row whose lock has expired. Same key, same body.
export async function sendingToUnknown(db: Db, writeId: string): Promise<boolean> {
  const rows = await db`update tms_writes set status = 'unknown' where id = ${writeId} and status = 'sending' returning 1`;
  return rows.length === 1;
}

// The writes of one "yes", in step order.
export async function proposalWrites(db: Db, proposalId: string) {
  return db<{ id: string; kind: WriteKind; step: number; status: string; attempts: number; last_error: string | null }>`
    select id, kind, step, status, attempts, last_error from tms_writes where proposal_id = ${proposalId} order by step`;
}

// The last accepted proposal of a chat, with its actions.
export async function lastAcceptedProposal(db: Db, conversationId: string) {
  const [row] = await db<{ id: string; actions: Action[] }>`
    select id, actions from proposals where conversation_id = ${conversationId} and status = 'accepted'
    order by decided_at desc limit 1`;
  return row;
}

export async function markReminded(db: Db, conversationId: string): Promise<void> {
  await db`update conversations set reminder_count = 1 where id = ${conversationId}`;
}

// ---------- conversations, proposals, settings, opt-outs ----------

export async function lockConversation(db: Db, conversationId: string) {
  const [row] = await db<{ tenant_id: string; shipment_id: string; state: string; mode: 'agent' | 'human' }>`
    select tenant_id, shipment_id, state, mode from conversations where id = ${conversationId} for update`;
  return row;
}

export type LockedChat = {
  id: string; tenant_id: string; shipment_id: string; state: string; mode: 'agent' | 'human'; close_reason: string | null;
  assigned_to: string | null; holder: string | null; customer_name: string; opted_out: boolean;
};

// The chat with who holds it and whether the customer opted out. The row is locked first and read
// again after, so a second click that waited for the lock sees what the first one saved.
export async function lockedChat(tx: Db, conversationId: string): Promise<LockedChat | undefined> {
  const locked = await lockConversation(tx, conversationId);
  if (!locked) return undefined;
  const [row] = await tx<Omit<LockedChat, 'opted_out'>>`
    select c.id, c.tenant_id, c.shipment_id, c.state, c.mode, c.close_reason, c.assigned_to, u.name as holder, s.customer_name
    from conversations c join shipments s on s.id = c.shipment_id left join ops_users u on u.id = c.assigned_to
    where c.id = ${conversationId}`;
  return { ...row!, opted_out: row!.state === 'opted_out' || (await shipmentOptedOut(tx, locked.shipment_id)) };
}

// A person takes the chat over, or gives it back to the bot (null). No timer runs either way.
export async function setHolder(tx: Db, conversationId: string, userId: string | null): Promise<void> {
  await tx`update conversations set mode = ${userId ? 'human' : 'agent'}, assigned_to = ${userId}, next_action = null,
    next_action_at = null, updated_at = now() where id = ${conversationId}`;
}

// The TMS writes of one chat in the order they finished, without opt-outs: the facts a hand-back uses.
export async function conversationWrites(db: Db, conversationId: string): Promise<{ kind: Action['kind']; status: string }[]> {
  return db<{ kind: Action['kind']; status: string }>`
    select kind, status from tms_writes where conversation_id = ${conversationId} and kind <> 'opt_out'
    order by finished_at nulls last, created_at, step`;
}

export async function hasOpenWrite(db: Db, conversationId: string): Promise<boolean> {
  const rows = await db`
    select 1 from tms_writes w join conversations c on c.shipment_id = w.shipment_id
    where c.id = ${conversationId} and w.kind <> 'opt_out' and w.status in ('queued','sending','unknown') limit 1`;
  return rows.length > 0;
}

export async function saveOutcome(db: Db, conversationId: string, outcome: string | null, resolvedAt: Date | null): Promise<void> {
  await db`update conversations set outcome = ${outcome}, resolved_at = ${resolvedAt}, updated_at = now() where id = ${conversationId}`;
}

// Section 5.3, rows 12 and 13: only a write in needs_human can be settled, and only once.
export async function settleWrite(db: Db, writeId: string, inTms: boolean): Promise<boolean> {
  const rows = await db`
    update tms_writes set status = ${inTms ? 'confirmed' : 'rejected'}, confirmed_by = ${inTms ? 'human' : null}, finished_at = now()
    where id = ${writeId} and status = 'needs_human' returning 1`;
  return rows.length === 1;
}

export async function lockShipment(db: Db, shipmentId: string): Promise<void> {
  await db`select 1 from shipments where id = ${shipmentId} for update`;
}

export async function getProposal(db: Db, proposalId: string) {
  const [row] = await db<{ status: string; actions: Action[]; conversation_id: string }>`
    select status, actions, conversation_id from proposals where id = ${proposalId}`;
  return row;
}

export async function getSetting<T>(db: Db, key: string): Promise<T | undefined> {
  const [row] = await db<{ value: T }>`select value from app_settings where key = ${key}`;
  return row?.value;
}

// Saves an opt-out for the shipment's phone in its tenant. Does nothing without a phone hash.
export async function saveOptOutForShipment(db: Db, shipmentId: string, conversationId: string | null): Promise<void> {
  await db`
    insert into opt_outs (tenant_id, phone_hash, conversation_id)
    select tenant_id, phone_hash, ${conversationId}::uuid from shipments where id = ${shipmentId} and phone_hash is not null
    on conflict (tenant_id, phone_hash) do nothing`;
}

export async function setTenantKeyStatus(db: Db, tenantId: string, status: 'ok' | 'rejected'): Promise<void> {
  await db`update tenants set key_status = ${status} where id = ${tenantId}`;
}

// ---------- intake ----------

// Finds the brand by its exact TMS name, or adds it. Two names can give the same key ("Zen Home"
// and "zen-home"), so a key that is taken gets a short hash of the name. `do nothing` covers both
// unique indexes, so two NDRs of a new brand arriving together are safe.
export async function upsertBrandByName(db: Db, b: { key: string; name: string; autoContact: boolean }): Promise<string> {
  const byName = async () => (await db<{ key: string }>`select key from brands where name = ${b.name}`)[0]?.key;
  const found = await byName();
  if (found) return found;
  const suffix = createHash('sha256').update(b.name).digest('hex').slice(0, 6);
  for (const key of [b.key, `${b.key}-${suffix}`]) {
    await db`insert into brands (key, name, auto_contact) values (${key}, ${b.name}, ${b.autoContact}) on conflict do nothing`;
    const saved = await byName();
    if (saved) return saved;
  }
  throw new Error('no free brand key');
}

// One shipment per AWB and tenant. A later NDR for the same AWB keeps the row.
export async function upsertShipment(
  db: Db,
  s: Parameters<typeof insertShipment>[1],
): Promise<string> {
  const [row] = await db<{ id: string }>`
    insert into shipments (tenant_id, awb, brand_key, customer_name, phone_enc, phone_hash, phone_masked,
      preferred_language, line1, landmark, city, pincode, item_name, cod_amount, payment_mode)
    values (${s.tenantId}, ${s.awb}, ${s.brandKey}, ${s.customerName}, ${s.phoneEnc ?? null}, ${s.phoneHash ?? null},
      ${s.phoneMasked ?? null}, ${s.preferredLanguage ?? null}, ${s.line1}, ${s.landmark ?? null}, ${s.city},
      ${s.pincode}, ${s.itemName ?? null}, ${s.codAmount ?? null}, ${s.paymentMode ?? 'COD'})
    on conflict (tenant_id, awb) do update set updated_at = now(), phone_enc = coalesce(shipments.phone_enc, excluded.phone_enc)
    returning id`;
  return row!.id;
}

export async function findNdrId(db: Db, tenantId: string, ndrId: string): Promise<string | undefined> {
  const [row] = await db<{ id: string }>`select id from ndrs where tenant_id = ${tenantId} and ndr_id = ${ndrId}`;
  return row?.id;
}

// ---------- conversations ----------

export type Draft = {
  goals?: ('reattempt' | 'address' | 'prepaid' | 'rto')[];
  date?: string;
  slot?: 'morning' | 'afternoon' | 'evening';
  dayNote?: 'too_far' | 'sunday' | 'today_gone';
  line1?: string;
  landmark?: string;
  pincode?: string;
  // Words like "evening" in an address part that the customer was already asked about: a name if repeated.
  checked_words?: string[];
  // Words the parser could not place (ParsedAddress.unsure).
  unsure_words?: string[];
  rejected_pincodes?: string[];
  pin_failures?: Record<string, number>;
  rto_reason?: 'not_ordered' | 'does_not_want' | 'other';
  asked?: string[];
  question?: string; // the open question, as last sent
  plain_yes?: number; // plain "yes" answers while collecting
  stop_asked?: 'cancel' | 'deliver';
  contradiction?: boolean;
  handoff_notice?: boolean;
};

export type ChatContext = {
  id: string;
  tenant_id: string;
  shipment_id: string;
  ndr_id: string;
  source: 'live' | 'eval' | 'demo';
  state: string;
  mode: 'agent' | 'human';
  reply_language: string;
  pending_field: string | null;
  draft: Draft;
  outcome: string | null;
  close_reason: string | null;
  handoff_reason: string | null;
  unclear_count: number;
  reminder_count: number;
  resolved_at: Date | null;
  next_action: 'remind' | 'handoff' | 'settle' | null;
  next_action_at: Date | null;
  // True when the customer wrote after our last message.
  customer_wrote_last: boolean;
  awb: string;
  customer_name: string;
  phone_hash: string | null;
  // The address the TMS holds now.
  ship_line1: string;
  ship_landmark: string | null;
  ship_pincode: string;
  city: string;
  item_name: string | null;
  cod_amount: number | null;
  booked_date: string | null;
  booked_slot: string | null;
  preferred_language: string | null;
  reason_code: string;
  courier_remark: string | null;
  brand_name: string;
  tone: 'friendly' | 'formal';
  allowed_actions: string[];
  languages: string[];
  remind_after_min: number;
  handoff_after_min: number;
};

export async function chatContext(db: Db, conversationId: string): Promise<ChatContext | undefined> {
  const [row] = await db<ChatContext>`
    select c.id, c.tenant_id, c.shipment_id, c.ndr_id, c.source, c.state, c.mode, c.reply_language, c.pending_field,
      c.draft, c.outcome, c.close_reason, c.handoff_reason, c.unclear_count::int as unclear_count,
      c.reminder_count::int as reminder_count, c.resolved_at, c.next_action, c.next_action_at,
      coalesce(c.last_customer_at > (select max(m.created_at) from messages m where m.conversation_id = c.id and m.sender <> 'customer'), false)
        as customer_wrote_last,
      s.awb, s.customer_name, s.phone_hash, s.line1 as ship_line1, s.landmark as ship_landmark, s.pincode as ship_pincode, s.city, s.item_name, s.cod_amount, s.booked_date::text as booked_date,
      s.booked_slot, s.preferred_language, n.reason_code, n.courier_remark,
      b.name as brand_name, b.tone, b.allowed_actions, b.languages, b.remind_after_min, b.handoff_after_min
    from conversations c
    join shipments s on s.id = c.shipment_id
    join ndrs n on n.id = c.ndr_id
    join brands b on b.key = s.brand_key
    where c.id = ${conversationId}`;
  return row;
}

// Writes the fields the engine changes. Only the engine calls this (rule: only engine.ts changes state).
// `handed_off_at` is set when the chat comes to a person and cleared when it leaves. Returns true when
// this save is a hand-off: a new one, or one for another reason.
export async function saveConversation(
  db: Db,
  c: Pick<ChatContext, 'id' | 'state' | 'reply_language' | 'pending_field' | 'draft' | 'outcome' | 'close_reason' | 'handoff_reason' | 'unclear_count' | 'resolved_at'> & {
    nextAction: 'remind' | 'handoff' | 'settle' | null;
    nextActionAt: Date | null;
  },
): Promise<boolean> {
  const [row] = await db<{ handed_off: boolean }>`
    update conversations c set state = ${c.state}, reply_language = ${c.reply_language}, pending_field = ${c.pending_field},
      draft = ${json(c.draft)}::text::jsonb, outcome = ${c.outcome}, close_reason = ${c.close_reason},
      handoff_reason = ${c.handoff_reason}, unclear_count = ${c.unclear_count}, resolved_at = ${c.resolved_at},
      next_action = ${c.nextAction}, next_action_at = ${c.nextActionAt}, updated_at = now(),
      handed_off_at = case when ${c.state} <> 'needs_human' then null when old.same then c.handed_off_at else now() end
    from (select id, state = 'needs_human' and handoff_reason is not distinct from ${c.handoff_reason} as same
          from conversations where id = ${c.id} for update) old
    where c.id = old.id
    returning c.state = 'needs_human' and not old.same as handed_off`;
  return row?.handed_off ?? false;
}

export async function noteCustomerMessage(db: Db, conversationId: string): Promise<void> {
  await db`update conversations set last_customer_at = now() where id = ${conversationId}`;
}

// A chat that starts as opted_out gets no message (section 5.2, row 2), so it has no first message time.
export async function createConversation(
  db: Db,
  c: {
    tenantId: string; shipmentId: string; ndrId: string; source: 'live' | 'eval' | 'demo'; chatToken: string;
    state: string; replyLanguage: string; pendingField: string | null; nextAction: 'remind' | null; nextActionAt: Date | null;
  },
): Promise<string> {
  const [row] = await db<{ id: string }>`
    insert into conversations (tenant_id, shipment_id, ndr_id, source, chat_token, state, reply_language, pending_field,
      next_action, next_action_at, first_message_at)
    values (${c.tenantId}, ${c.shipmentId}, ${c.ndrId}, ${c.source}, ${c.chatToken}, ${c.state}, ${c.replyLanguage},
      ${c.pendingField}, ${c.nextAction}, ${c.nextActionAt}, case when ${c.state}::text = 'opted_out' then null else now() end)
    returning id`;
  return row!.id;
}

export async function shipmentForStart(db: Db, shipmentId: string, ndrId: string) {
  const [row] = await db<{
    tenant_id: string; customer_name: string; phone_hash: string | null; city: string; item_name: string | null;
    cod_amount: number | null; preferred_language: 'en' | 'hi' | 'ta' | null; reason_code: string; courier_remark: string | null;
    brand_name: string; tone: 'friendly' | 'formal'; languages: string[]; allowed_actions: string[]; remind_after_min: number;
  }>`
    select s.tenant_id, s.customer_name, s.phone_hash, s.city, s.item_name, s.cod_amount, s.preferred_language,
      n.reason_code, n.courier_remark, b.name as brand_name, b.tone, b.languages, b.allowed_actions, b.remind_after_min
    from shipments s join ndrs n on n.id = ${ndrId} join brands b on b.key = s.brand_key
    where s.id = ${shipmentId}`;
  return row;
}

// ---------- test hooks (section 3.7) ----------

// The newest conversation of a shipment, to decide between "same chat again" and "supersede".
export async function latestConversation(db: Db, shipmentId: string) {
  const [row] = await db<{ id: string; source: string; ndr_id: string; state: string; close_reason: string | null; customer_wrote: boolean }>`
    select id, source, ndr_id, state, close_reason, last_customer_at is not null as customer_wrote
    from conversations where shipment_id = ${shipmentId} order by created_at desc, id desc limit 1`;
  return row;
}

export async function liveConversations(db: Db, shipmentId: string): Promise<string[]> {
  const rows = await db<{ id: string }>`
    select id from conversations where shipment_id = ${shipmentId} and state not in ('resolved', 'closed', 'opted_out')`;
  return rows.map((r) => r.id);
}

// The first message the bot saved in a conversation: its opening.
export async function openingText(db: Db, conversationId: string): Promise<string[]> {
  const rows = await db<{ body: string }>`
    select body from messages where conversation_id = ${conversationId} and sender = 'agent' order by seq limit 1`;
  return rows.map((r) => r.body);
}

// For the message hook: is this a test-hook chat, and has a newer one replaced it?
export async function hookConversation(db: Db, conversationId: string) {
  const [row] = await db<{ source: string; superseded: boolean }>`
    select c.source, c.close_reason is not distinct from 'superseded' or exists (
      select 1 from conversations n where n.shipment_id = c.shipment_id and n.created_at > c.created_at) as superseded
    from conversations c where c.id = ${conversationId}`;
  return row;
}

// ---------- proposals ----------

export async function openProposal(db: Db, conversationId: string) {
  const [row] = await db<{ id: string; actions: Action[]; confirm_text: string }>`
    select id, actions, confirm_text from proposals where conversation_id = ${conversationId} and status = 'open'`;
  return row;
}

// The id of the closed proposal, or undefined when none was open.
export async function closeOpenProposal(db: Db, conversationId: string, status: 'replaced' | 'declined'): Promise<string | undefined> {
  const [row] = await db<{ id: string }>`
    update proposals set status = ${status}, decided_at = now() where conversation_id = ${conversationId} and status = 'open' returning id`;
  return row?.id;
}

// ---------- opt-outs ----------

// True when the customer of this shipment said STOP, on this chat or on another one with the same phone.
export async function shipmentOptedOut(db: Db, shipmentId: string): Promise<boolean> {
  const [row] = await db<{ out: boolean }>`
    select exists (select 1 from tms_writes where shipment_id = ${shipmentId} and kind = 'opt_out')
      or exists (select 1 from shipments s join opt_outs o on o.tenant_id = s.tenant_id and o.phone_hash = s.phone_hash
                 where s.id = ${shipmentId}) as out`;
  return row!.out;
}

export async function isOptedOut(db: Db, tenantId: string, phoneHash: string | null): Promise<boolean> {
  if (!phoneHash) return false;
  const rows = await db`select 1 from opt_outs where tenant_id = ${tenantId} and phone_hash = ${phoneHash}`;
  return rows.length > 0;
}

// Section 3.6, step 2, in the caller's transaction. Returns the opt_out writes to send.
export async function saveOptOut(
  db: Db,
  o: { tenantId: string; shipmentId: string; conversationId: string; phoneHash: string | null },
): Promise<string[]> {
  if (o.phoneHash) {
    await db`insert into opt_outs (tenant_id, phone_hash, conversation_id) values (${o.tenantId}, ${o.phoneHash}, ${o.conversationId})
      on conflict (tenant_id, phone_hash) do nothing`;
  }
  await db`update proposals set status = 'replaced', decided_at = now()
    where status = 'open' and conversation_id in (
      select c.id from conversations c join shipments s on s.id = c.shipment_id
      where c.id = ${o.conversationId} or (${o.phoneHash}::text is not null and s.tenant_id = ${o.tenantId} and s.phone_hash = ${o.phoneHash}))`;
  // A booking the TMS confirmed before STOP stays, and so does its outcome (section 3.6, step 7).
  await db`update conversations c set state = 'opted_out', outcome = coalesce(c.outcome, 'opted_out'), next_action = null, next_action_at = null, pending_field = null, updated_at = now()
    from shipments s
    where s.id = c.shipment_id and c.state not in ('opted_out')
      and (c.id = ${o.conversationId} or (${o.phoneHash}::text is not null and s.tenant_id = ${o.tenantId} and s.phone_hash = ${o.phoneHash}))
      and (c.id = ${o.conversationId} or c.state not in ('resolved', 'closed'))`;
  const rows = await db<{ id: string }>`
    insert into tms_writes (tenant_id, shipment_id, conversation_id, kind, body, body_hash)
    select s.tenant_id, s.id, ${o.conversationId}::uuid, 'opt_out', '{}'::jsonb, ${bodyHash({})}
    from shipments s
    where s.id = ${o.shipmentId} or (${o.phoneHash}::text is not null and s.tenant_id = ${o.tenantId} and s.phone_hash = ${o.phoneHash})
    on conflict do nothing
    returning id`;
  return rows.map((r) => r.id);
}

// ---------- LLM calls (section 7.9) ----------

// The last few messages before the one being read, oldest first, for the LLM prompt.
export async function recentMessages(db: Db, conversationId: string, limit: number) {
  const rows = await db<{ sender: string; template_key: string | null; body: string; body_masked: string; has_address: boolean }>`
    select sender, template_key, body, body_masked, has_address from messages
    where conversation_id = ${conversationId} order by seq desc limit ${limit}`;
  return [...rows].reverse();
}

export async function insertLlmCall(db: Db, c: LlmCall & { conversationId: string; messageId: string }): Promise<void> {
  await db`
    insert into llm_calls (conversation_id, message_id, provider, model, prompt_version, input_tokens, cached_tokens,
      output_tokens, cost_inr, latency_ms, result)
    values (${c.conversationId}, ${c.messageId}, ${c.provider}, ${c.model}, ${c.promptVersion}, ${c.inputTokens},
      ${c.cachedTokens}, ${c.outputTokens}, ${c.costInr}, ${c.latencyMs}, ${c.result})`;
}

// Rupees spent since a moment, to restore the daily cap after a start.
export async function llmCostSince(db: Db, since: Date): Promise<number> {
  const [row] = await db<{ inr: string }>`select coalesce(sum(cost_inr), 0)::text as inr from llm_calls where created_at >= ${since}`;
  return Number(row!.inr);
}

// ---------- pincode cache: "served" answers only ----------

export async function isPincodeServed(db: Db, pincode: string): Promise<boolean> {
  const rows = await db`select 1 from pincode_cache where pincode = ${pincode}`;
  return rows.length > 0;
}

export async function savePincodeServed(db: Db, pincode: string): Promise<void> {
  await db`insert into pincode_cache (pincode) values (${pincode}) on conflict (pincode) do update set checked_at = now()`;
}

// ---------- sync (section 3.1) ----------

// The TMS ids of every NDR saved for this tenant, loaded once when the sync starts.
export async function knownNdrIds(db: Db, tenantId: string): Promise<string[]> {
  const rows = await db<{ ndr_id: string }>`select ndr_id from ndrs where tenant_id = ${tenantId}`;
  return rows.map((r) => r.ndr_id);
}

export async function syncState(db: Db, tenantId: string): Promise<{ import_done: boolean; next_page: number }> {
  await db`insert into sync_state (tenant_id) values (${tenantId}) on conflict (tenant_id) do nothing`;
  const [row] = await db<{ import_done: boolean; next_page: number }>`
    select import_done, next_page from sync_state where tenant_id = ${tenantId}`;
  return row!;
}

export async function saveImportPage(db: Db, tenantId: string, nextPage: number, done: boolean): Promise<void> {
  await db`
    update sync_state set next_page = ${nextPage}, import_done = ${done}, updated_at = now() where tenant_id = ${tenantId}`;
}

export async function noteNewNdrs(db: Db, tenantId: string): Promise<void> {
  await db`update sync_state set last_new_at = now(), updated_at = now() where tenant_id = ${tenantId}`;
}

// The four start gates of section 3.1, step 4, in one query. `live_open` counts the chats this
// tenant opened by itself that are still going, for MAX_AUTO_OPEN.
export async function contactGate(db: Db, o: { tenantId: string; shipmentId: string; ndrId: string }) {
  const [row] = await db<{ auto_contact: boolean; opted_out: boolean; live_for_ndr: boolean; live_open: number }>`
    select b.auto_contact,
      exists (select 1 from opt_outs o where o.tenant_id = s.tenant_id and o.phone_hash = s.phone_hash) as opted_out,
      exists (select 1 from conversations c where c.ndr_id = ${o.ndrId} and c.state not in ('resolved', 'closed', 'opted_out')) as live_for_ndr,
      (select count(*)::int from conversations c where c.tenant_id = ${o.tenantId} and c.source = 'live'
         and c.state not in ('resolved', 'closed', 'opted_out')) as live_open
    from shipments s join brands b on b.key = s.brand_key
    where s.id = ${o.shipmentId}`;
  return row!;
}

// Open NDRs of a tenant that never had a chat and whose brand and customer allow one: the app stopped
// between saving the NDR and its first message, or MAX_AUTO_OPEN held a first-import NDR back.
// NDRs of later polls come first, then first-import ones, oldest first.
export async function uncontactedNdrs(db: Db, tenantId: string) {
  return db<{ id: string; tms_ndr_id: string; shipment_id: string; awb: string; first_import: boolean }>`
    select n.id, n.ndr_id as tms_ndr_id, n.shipment_id, s.awb, n.first_import
    from ndrs n join shipments s on s.id = n.shipment_id join brands b on b.key = s.brand_key
    where n.tenant_id = ${tenantId} and n.tms_status = 'open' and b.auto_contact
      and not exists (select 1 from conversations c where c.ndr_id = n.id)
      and not exists (select 1 from opt_outs o where o.tenant_id = s.tenant_id and o.phone_hash = s.phone_hash)
    order by n.first_import, n.first_seen_at, n.ndr_id`;
}

// Chats this tenant opened by itself that are still going (MAX_AUTO_OPEN).
export async function liveOpenCount(db: Db, tenantId: string): Promise<number> {
  const [row] = await db<{ n: number }>`
    select count(*)::int as n from conversations
    where tenant_id = ${tenantId} and source = 'live' and state not in ('resolved', 'closed', 'opted_out')`;
  return row!.n;
}

export async function markNdrClosed(db: Db, ndrId: string): Promise<void> {
  await db`update ndrs set tms_status = 'closed' where id = ${ndrId}`;
}

export async function liveConversationForNdr(db: Db, ndrId: string): Promise<string | undefined> {
  const [row] = await db<{ id: string }>`
    select id from conversations where ndr_id = ${ndrId} and state not in ('resolved', 'closed', 'opted_out')`;
  return row?.id;
}

export async function chatToken(db: Db, conversationId: string): Promise<string> {
  const [row] = await db<{ chat_token: string }>`select chat_token from conversations where id = ${conversationId}`;
  return row!.chat_token;
}

// ---------- customer chat (section 9.4) ----------

export type ChatMessage = { seq: number; sender: 'customer' | 'agent' | 'human'; body: string; client_msg_id: string | null; created_at: Date };

export async function chatByToken(db: Db, token: string) {
  const [row] = await db<{ id: string; mode: 'agent' | 'human'; reply_language: string; brand: string; item: string | null; opted_out: boolean }>`
    select c.id, c.mode, c.reply_language, b.name as brand, s.item_name as item,
      c.state = 'opted_out' or exists (
        select 1 from opt_outs o where o.tenant_id = s.tenant_id and o.phone_hash = s.phone_hash) as opted_out
    from conversations c join shipments s on s.id = c.shipment_id join brands b on b.key = s.brand_key
    where c.chat_token = ${token}`;
  return row;
}

export async function chatMessages(db: Db, conversationId: string, afterSeq: number): Promise<ChatMessage[]> {
  return db<ChatMessage>`
    select seq, sender, body, client_msg_id, created_at from messages
    where conversation_id = ${conversationId} and seq > ${afterSeq} order by seq`;
}

export async function lastSeqOf(db: Db, conversationId: string): Promise<number> {
  const [row] = await db<{ last_seq: number }>`select last_seq from conversations where id = ${conversationId}`;
  return row?.last_seq ?? 0;
}

export async function seqOfClientMessage(db: Db, conversationId: string, clientMsgId: string): Promise<number | undefined> {
  const [row] = await db<{ seq: number }>`
    select seq from messages where conversation_id = ${conversationId} and client_msg_id = ${clientMsgId}`;
  return row?.seq;
}

// What we sent after one customer message, up to the customer's next message.
export async function repliesTo(db: Db, conversationId: string, seq: number): Promise<ChatMessage[]> {
  return db<ChatMessage>`
    select seq, sender, body, client_msg_id, created_at from messages
    where conversation_id = ${conversationId} and seq > ${seq} and sender <> 'customer'
      and seq < coalesce((select min(seq) from messages where conversation_id = ${conversationId} and seq > ${seq} and sender = 'customer'), 2147483647)
    order by seq`;
}

// ---------- console: users, phones, brands, start (sections 9.6 and 9.7) ----------

// Adds a user, or gives the user with this email a new password, name and rights.
export async function saveOpsUser(
  db: Db,
  u: { email: string; name: string; passwordHash: string; role: 'admin' | 'agent'; phoneAccess: boolean },
): Promise<string> {
  const [row] = await db<{ id: string }>`
    insert into ops_users (email, name, password_hash, role, phone_access)
    values (${u.email}, ${u.name}, ${u.passwordHash}, ${u.role}, ${u.phoneAccess})
    on conflict (email) do update set name = excluded.name, password_hash = excluded.password_hash,
      role = excluded.role, phone_access = excluded.phone_access
    returning id`;
  return row!.id;
}

export async function opsUserByEmail(db: Db, email: string) {
  const [row] = await db<{ id: string; name: string; role: 'admin' | 'agent'; password_hash: string }>`
    select id, name, role, password_hash from ops_users where email = ${email}`;
  return row;
}

export async function opsUserById(db: Db, id: string) {
  const [row] = await db<{ name: string; role: 'admin' | 'agent'; phone_access: boolean }>`
    select name, role, phone_access from ops_users where id = ${id}`;
  return row;
}

export async function shipmentPhone(db: Db, shipmentId: string) {
  const [row] = await db<{ tenant_id: string; awb: string; phone_enc: string | null }>`
    select tenant_id, awb, phone_enc from shipments where id = ${shipmentId}`;
  return row;
}

export async function savePhone(db: Db, shipmentId: string, phoneEnc: string): Promise<void> {
  await db`update shipments set phone_enc = ${phoneEnc} where id = ${shipmentId}`;
}

export type BrandSettings = {
  auto_contact: boolean; tone: 'friendly' | 'formal'; allowed_actions: string[]; languages: string[];
  remind_after_min: number; handoff_after_min: number;
};

// False when there is no such brand.
export async function saveBrandSettings(db: Db, key: string, b: BrandSettings): Promise<boolean> {
  const rows = await db`
    update brands set auto_contact = ${b.auto_contact}, tone = ${b.tone},
      allowed_actions = array(select jsonb_array_elements_text(${json(b.allowed_actions)}::text::jsonb)),
      languages = array(select jsonb_array_elements_text(${json(b.languages)}::text::jsonb)),
      remind_after_min = ${b.remind_after_min}, handoff_after_min = ${b.handoff_after_min}, updated_at = now()
    where key = ${key} returning 1`;
  return rows.length === 1;
}

// The newest NDR of a shipment, for "Start chat".
export async function newestNdr(db: Db, shipmentId: string) {
  const [row] = await db<{ id: string; tms_ndr_id: string; tenant_id: string; awb: string; has_chat: boolean }>`
    select n.id, n.ndr_id as tms_ndr_id, n.tenant_id, s.awb, exists (select 1 from conversations c where c.ndr_id = n.id) as has_chat
    from ndrs n join shipments s on s.id = n.shipment_id
    where n.shipment_id = ${shipmentId} order by n.attempted_at desc, n.first_seen_at desc limit 1`;
  return row;
}

// ---------- console: reading (section 9.7) ----------

export type OpsListFilter = {
  needsPerson: boolean;
  states: string | null; // comma-separated
  mode: 'agent' | 'human' | null;
  holder: string | null; // an ops user id
  reason: string | null;
  language: string | null;
  brand: string | null;
  outcome: string | null; // 'none': no outcome yet
  source: string | null;
  awb: string | null; // full or first characters
  newest: boolean;
  limit: number;
  offset: number;
};

export type OpsListRow = {
  id: string; awb: string; brand: string; customer_name: string; phone_masked: string | null; reason_code: string; courier_remark: string | null;
  reply_language: string; state: string; mode: 'agent' | 'human'; holder: string | null; handoff_reason: string | null; close_reason: string | null;
  outcome: string | null; source: string; waiting_since: Date | null;
  sender: 'customer' | 'agent' | 'human' | null; body: string | null; message_at: Date | null; message_by: string | null;
};

// "Needs a person" is every chat the bot is silent in: handed off, or held by a person. It is waiting
// since the hand-off, until the team answers; then since the customer's next message; and it waits
// for nobody (null, last in the list) while the team wrote last.
export async function opsConversations(db: Db, f: OpsListFilter): Promise<{ total: number; rows: OpsListRow[] }> {
  const rows = await db<OpsListRow & { total: number }>`
    with chats as (
      select c.id, s.awb, b.name as brand, s.customer_name, s.phone_masked, n.reason_code, n.courier_remark, c.reply_language,
        c.state, c.mode, u.name as holder, c.handoff_reason, c.close_reason, c.outcome, c.source,
        m.sender, m.body, m.created_at as message_at, mu.name as message_by, c.created_at,
        case
          when c.state in ('closed', 'opted_out') or (c.mode = 'agent' and c.state <> 'needs_human') then null
          when c.state = 'needs_human' and not exists (
            select 1 from messages h where h.conversation_id = c.id and h.sender = 'human' and h.created_at >= c.handed_off_at) then c.handed_off_at
          when m.sender = 'customer' then c.last_customer_at
        end as waiting_since
      from conversations c
      join shipments s on s.id = c.shipment_id
      join ndrs n on n.id = c.ndr_id
      join brands b on b.key = s.brand_key
      left join ops_users u on u.id = c.assigned_to
      left join messages m on m.conversation_id = c.id and m.seq = c.last_seq
      left join ops_users mu on mu.id = m.ops_user_id
      where (not ${f.needsPerson}::boolean or c.state = 'needs_human' or (c.mode = 'human' and c.state not in ('closed', 'opted_out')))
        and (${f.states}::text is null or c.state = any (string_to_array(${f.states}::text, ',')))
        and (${f.mode}::text is null or c.mode = ${f.mode}::text)
        and (${f.holder}::uuid is null or c.assigned_to = ${f.holder}::uuid)
        and (${f.reason}::text is null or n.reason_code = ${f.reason}::text)
        and (${f.language}::text is null or c.reply_language = ${f.language}::text)
        and (${f.brand}::text is null or s.brand_key = ${f.brand}::text)
        and (${f.outcome}::text is null or coalesce(c.outcome, 'none') = ${f.outcome}::text)
        and (${f.source}::text is null or c.source = ${f.source}::text)
        and (${f.awb}::text is null or starts_with(upper(s.awb), upper(${f.awb}::text)))
    ), ordered as (
      select *, row_number() over (order by
        case when ${f.newest}::boolean then null else waiting_since end nulls last, coalesce(message_at, created_at) desc, id) as place
      from chats
    )
    select t.total, p.* from (select count(*)::int as total from chats) t
    left join lateral (select * from ordered order by place limit ${f.limit}::int offset ${f.offset}::int) p on true
    order by p.place`;
  return { total: rows[0]!.total, rows: rows.filter((r) => r.id !== null) };
}

export async function needsPersonCount(db: Db): Promise<number> {
  const [row] = await db<{ n: number }>`
    select count(*)::int as n from conversations
    where state = 'needs_human' or (mode = 'human' and state not in ('closed', 'opted_out'))`;
  return row!.n;
}

export async function opsConversation(db: Db, conversationId: string) {
  const [row] = await db<{
    id: string; state: string; mode: 'agent' | 'human'; assigned_to: string | null; holder: string | null; reply_language: 'en' | 'hinglish' | 'hi' | 'ta';
    source: string; outcome: string | null; handoff_reason: string | null; close_reason: string | null; draft: Draft; chat_token: string;
    next_action: 'remind' | 'handoff' | 'settle' | null; next_action_at: Date | null;
    shipment_id: string; awb: string; customer_name: string; phone_masked: string | null; line1: string; landmark: string | null; city: string; pincode: string;
    item_name: string | null; cod_amount: number | null; payment_mode: string;
    brand: string; allowed_actions: string[]; reason_code: string; courier_remark: string | null; attempt_no: number; attempted_at: Date;
    unchanged_since_takeover: boolean;
  }>`
    select c.id, c.state, c.mode, c.assigned_to, u.name as holder, c.reply_language, c.source, c.outcome, c.handoff_reason, c.close_reason,
      c.draft, c.chat_token, c.next_action, c.next_action_at,
      s.id as shipment_id, s.awb, s.customer_name, s.phone_masked, s.line1, s.landmark, s.city, s.pincode, s.item_name, s.cod_amount, s.payment_mode,
      b.name as brand, b.allowed_actions, n.reason_code, n.courier_remark, n.attempt_no::int as attempt_no, n.attempted_at,
      c.mode = 'human' and not exists (
        select 1 from tms_writes w where w.shipment_id = c.shipment_id and w.kind <> 'opt_out' and w.status = 'confirmed'
          and w.finished_at > (select max(e.created_at) from shipment_events e
            where e.shipment_id = c.shipment_id and e.conversation_id = c.id and e.type = 'human_took_over')) as unchanged_since_takeover
    from conversations c join shipments s on s.id = c.shipment_id join ndrs n on n.id = c.ndr_id join brands b on b.key = s.brand_key
    left join ops_users u on u.id = c.assigned_to
    where c.id = ${conversationId}`;
  return row;
}

export async function opsMessages(db: Db, conversationId: string) {
  return db<{ seq: number; sender: 'customer' | 'agent' | 'human'; body: string; created_at: Date; by: string | null }>`
    select m.seq, m.sender, m.body, m.created_at, u.name as by
    from messages m left join ops_users u on u.id = m.ops_user_id where m.conversation_id = ${conversationId} order by m.seq`;
}

export async function opsWrites(db: Db, shipmentId: string) {
  return db<PastRow & { confirmed_by: string | null; last_http: number | null; last_error: string | null; next_attempt_at: Date | null }>`
    select id, kind, body, status, attempts::int as attempts, confirmed_by, last_http::int as last_http, last_error, next_attempt_at, created_at, finished_at
    from tms_writes where shipment_id = ${shipmentId} order by created_at, step`;
}
type PastRow = { id: string; kind: WriteKind; body: Record<string, unknown>; status: string; attempts: number; created_at: Date; finished_at: Date | null };

// The bot's last question to the customer in this chat, answered, open or replaced.
export async function lastBotProposal(db: Db, conversationId: string) {
  const [row] = await db<{ status: string; actions: Action[]; confirm_text: string; created_at: Date }>`
    select status, actions, confirm_text, created_at from proposals
    where conversation_id = ${conversationId} and origin = 'agent' order by created_at desc limit 1`;
  return row;
}

// The timeline. `text` is the message, or the question the customer answered, that the event is about.
export async function shipmentTimeline(db: Db, shipmentId: string) {
  return db<{ id: string; type: string; actor: string; by: string | null; at: Date; data: Record<string, unknown>; write_id: string | null; text: string | null }>`
    select e.id::text as id, e.type, e.actor, u.name as by, e.created_at as at, e.data, e.write_id, coalesce(m.body, p.confirm_text) as text
    from shipment_events e
    left join ops_users u on u.id = e.ops_user_id
    left join messages m on m.conversation_id = e.conversation_id and m.seq = (e.data->>'seq')::int
    left join proposals p on p.id = (e.data->>'proposal_id')::uuid
    where e.shipment_id = ${shipmentId} order by e.id`;
}

export async function shipmentExists(db: Db, shipmentId: string): Promise<boolean> {
  return (await db`select 1 from shipments where id = ${shipmentId}`).length > 0;
}

export async function allBrands(db: Db): Promise<({ key: string; name: string } & BrandSettings)[]> {
  return db<{ key: string; name: string } & BrandSettings>`
    select key, name, auto_contact, tone, allowed_actions, languages, remind_after_min, handoff_after_min from brands order by lower(name)`;
}

export type ProblemRow = {
  id: string; status: 'needs_human' | 'unknown' | 'rejected'; kind: WriteKind; body: Record<string, unknown>; attempts: number;
  last_http: number | null; last_error: string | null; next_attempt_at: Date | null; created_at: Date; conversation_id: string | null;
  awb: string; brand: string; customer_name: string; readback: string | null; checked_by: string | null; checked_note: string | null; checked_at: Date | null;
};

// Section 10.6. The ones a person must check come first, the longest waiting on top; then the ones the
// app still retries; then the refused ones, newest first. `checked_*`: a person said it is not in the TMS.
export async function problemWrites(db: Db, o: { statuses: string; limit: number; offset: number }): Promise<ProblemRow[]> {
  return db<ProblemRow>`
    select w.id, w.status, w.kind, w.body, w.attempts::int as attempts, w.last_http::int as last_http, w.last_error,
      case when w.status = 'unknown' then w.next_attempt_at end as next_attempt_at, w.created_at, w.conversation_id,
      s.awb, b.name as brand, s.customer_name, rb.result as readback, ck.name as checked_by, ck.note as checked_note, ck.created_at as checked_at
    from tms_writes w join shipments s on s.id = w.shipment_id join brands b on b.key = s.brand_key
    left join lateral (
      select e.data->>'result' as result from shipment_events e
      where e.shipment_id = w.shipment_id and e.write_id = w.id and e.type = 'tms_readback' order by e.id desc limit 1) rb on true
    left join lateral (
      select u.name, e.data->>'note' as note, e.created_at from shipment_events e join ops_users u on u.id = e.ops_user_id
      where e.shipment_id = w.shipment_id and e.write_id = w.id and e.type = 'tms_write_rejected' and e.actor = 'human' limit 1) ck on true
    where w.status = any (string_to_array(${o.statuses}::text, ','))
    order by array_position(array['needs_human', 'unknown', 'rejected'], w.status),
      case when w.status = 'needs_human' then w.created_at end, w.created_at desc, w.id
    limit ${o.limit}::int offset ${o.offset}::int`;
}

export type NotContactedRow = {
  id: string; awb: string; brand: string; customer_name: string; reason_code: string; courier_remark: string | null; attempt_no: number; attempted_at: Date;
  why: 'opted_out' | 'not_pilot' | 'old_customer' | 'limit' | 'waiting';
};

// Section 10.5: our own shipments whose newest NDR is open and never had a chat, newest attempt first.
// The reasons are the start gates of section 3.1; `waiting` passes them all, so the next full read starts it.
export async function notContacted(
  db: Db, f: { maxOpen: number; brand: string | null; reason: string | null; why: string | null; limit: number; offset: number },
): Promise<{ total: number; rows: NotContactedRow[] }> {
  const old = await oldCustomerNdrs(db);
  const rows = await db<NotContactedRow & { total: number }>`
    with live as (
      select count(*) as n from conversations c join tenants t on t.id = c.tenant_id
      where t.kind = 'own' and c.source = 'live' and c.state not in ('resolved', 'closed', 'opted_out')
    ), waiting as (
      select s.id, s.awb, b.name as brand, s.customer_name, n.reason_code, n.courier_remark, n.attempt_no::int as attempt_no, n.attempted_at,
        case
          when exists (select 1 from opt_outs o where o.tenant_id = s.tenant_id and o.phone_hash = s.phone_hash)
            or exists (select 1 from tms_writes w where w.shipment_id = s.id and w.kind = 'opt_out') then 'opted_out'
          when not b.auto_contact then 'not_pilot'
          when n.id in (select x::uuid from jsonb_array_elements_text(${json(old)}::text::jsonb) x) then 'old_customer'
          when n.first_import and live.n >= ${f.maxOpen}::int then 'limit'
          else 'waiting'
        end as why
      from live, shipments s
      join tenants t on t.id = s.tenant_id and t.kind = 'own'
      join brands b on b.key = s.brand_key
      join lateral (select * from ndrs x where x.shipment_id = s.id order by x.attempted_at desc, x.first_seen_at desc limit 1) n on true
      where n.tms_status = 'open' and not exists (select 1 from conversations c where c.ndr_id = n.id)
        and (${f.brand}::text is null or s.brand_key = ${f.brand}::text)
        and (${f.reason}::text is null or n.reason_code = ${f.reason}::text)
    ), wanted as (select * from waiting where ${f.why}::text is null or why = ${f.why}::text)
    select t.total, p.* from (select count(*)::int as total from wanted) t
    left join lateral (select * from wanted order by attempted_at desc, awb limit ${f.limit}::int offset ${f.offset}::int) p on true
    order by p.attempted_at desc, p.awb`;
  return { total: rows[0]!.total, rows: rows.filter((r) => r.id !== null) };
}

export async function possibleAddressLeaks(db: Db): Promise<number> {
  const [row] = await db<{ n: number }>`
    select count(*)::int as n from shipment_events where type = 'message_read' and data->>'possible_address_leak' = 'true'`;
  return row!.n;
}

export async function problemCounts(db: Db): Promise<{ needs_human: number; unknown: number; rejected: number }> {
  const [row] = await db<{ needs_human: number; unknown: number; rejected: number }>`
    select count(*) filter (where status = 'needs_human')::int as needs_human, count(*) filter (where status = 'unknown')::int as unknown,
      count(*) filter (where status = 'rejected')::int as rejected
    from tms_writes where status in ('needs_human', 'unknown', 'rejected')`;
  return row!;
}

// ---------- metrics (section 10.7) ----------

export type MetricsFilter = { from: Date; to: Date; brand: string | null; sources: string[] | null };
// Counts come back as text or number, depending on the driver.
type Count = string | number;
export type MetricsRow = Record<
  'contacted' | 'replied' | 'resolved' | 'booked' | 'fixed' | 'rto' | 'needs_human' | 'opted_out' | 'fresh_ndrs' | 'fresh_within_30' | 'messages_sent' | 'llm_cost_inr', Count
> & Record<'median_minutes_to_resolve' | 'rescued_pct' | 'rescued_or_fixed_pct' | 'within_30_pct' | 'est_live_cost_per_rescued', Count | null>;

// Read at the first use. `npm run build` puts the file next to the bundle.
let metricsSql: Promise<string> | null = null;
const arrayText = (values: string[] | null) => values && `{${values.join(',')}}`;

export async function metrics(db: Db, f: MetricsFilter, goLiveAt: Date, messagePriceInr: number): Promise<MetricsRow> {
  metricsSql ??= readFile(new URL('./metrics.sql', import.meta.url), 'utf8');
  const [row] = await db.query<MetricsRow>(await metricsSql, [f.from, f.to, f.brand, arrayText(f.sources), goLiveAt, messagePriceInr]);
  return row!;
}

// The two splits metrics.sql does not return, over the same rows as there. Outcomes: one chat per NDR, the
// same one. Confirmed writes: all chats of the NDR, like the messages and the cost, because all were sent.
export async function metricsSplits(db: Db, f: MetricsFilter): Promise<{ what: 'outcome' | 'write'; name: string; n: number }[]> {
  return db<{ what: 'outcome' | 'write'; name: string; n: number }>`
    with chats as (
      select c.id, c.ndr_id, c.outcome, c.close_reason, c.first_message_at from conversations c join shipments s on s.id = c.shipment_id
      where c.first_message_at >= ${f.from} and c.first_message_at < ${f.to}
        and (${f.brand}::text is null or s.brand_key = ${f.brand}::text)
        and (${arrayText(f.sources)}::text[] is null or c.source = any (${arrayText(f.sources)}::text[]))
    ), c as (
      select distinct on (ndr_id) * from chats where close_reason is distinct from 'superseded'
      order by ndr_id, (outcome is not null) desc, first_message_at desc, id
    )
    select 'outcome' as what, outcome as name, count(*)::int as n from c where outcome is not null group by outcome
    union all
    select 'write', w.confirmed_by, count(*)::int from tms_writes w join chats on chats.id = w.conversation_id where w.status = 'confirmed' group by w.confirmed_by`;
}

// ---------- setup (scripts/seed.ts) ----------

// Only the brands in `names` contact customers by themselves.
export async function setAutoContact(db: Db, names: string[]): Promise<void> {
  await db`
    update brands set auto_contact = name in (select jsonb_array_elements_text(${json(names)}::text::jsonb)), updated_at = now()`;
}

export async function saveSetting(db: Db, key: string, value: unknown): Promise<void> {
  await db`
    insert into app_settings (key, value) values (${key}, ${json(value)}::text::jsonb)
    on conflict (key) do update set value = excluded.value, updated_at = now()`;
}

// ---------- simulated customers (scripts/fill-demo.ts) ----------

// The tenant of a TMS key, without adding it.
export async function tenantByKey(db: Db, apiKeyHash: string): Promise<{ id: string; kind: 'own' | 'eval' } | undefined> {
  const [row] = await db<{ id: string; kind: 'own' | 'eval' }>`select id, kind from tenants where api_key_hash = ${apiKeyHash}`;
  return row;
}

// Open NDRs of these brands with this reason and city, whose shipment never had a chat and whose customer did not opt out.
export async function freeNdrs(db: Db, o: { tenantId: string; brands: string[]; reason: string; city: string }) {
  return db<{ id: string; tms_ndr_id: string; shipment_id: string; awb: string }>`
    select n.id, n.ndr_id as tms_ndr_id, n.shipment_id, s.awb
    from ndrs n join shipments s on s.id = n.shipment_id join brands b on b.key = s.brand_key
    where n.tenant_id = ${o.tenantId} and n.tms_status = 'open' and n.reason_code = ${o.reason} and s.city = ${o.city}
      and b.name in (select jsonb_array_elements_text(${json(o.brands)}::text::jsonb))
      and not exists (select 1 from conversations c where c.shipment_id = s.id)
      and not exists (select 1 from opt_outs o where o.tenant_id = s.tenant_id and o.phone_hash = s.phone_hash)
    order by n.ndr_id`;
}

// The backup of the demo page (src/sync/demo.ts): takes one open NDR that nobody was contacted about, so
// that no other visitor gets it. The lock makes visitors take turns, so the day's limit holds too. Mumbai
// comes first, because the example address on the page is there.
const DEMO_CLAIM_LOCK = 26_12_2026;
export type ClaimedNdr = { id: string; tms_ndr_id: string; shipment_id: string; awb: string; city: string };

export async function claimDemoNdr(
  db: Db,
  o: { tenantId: string; brands: string[]; reason: string; dayStart: Date; max: number },
): Promise<ClaimedNdr | undefined> {
  return db.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(${DEMO_CLAIM_LOCK})`;
    if ((await demoClaimsSince(tx, o.dayStart)) >= o.max) return undefined;
    const [row] = await tx<ClaimedNdr>`
      update ndrs c set demo_claimed_at = ${now()}
      from (
        select n.id, s.awb, s.city
        from ndrs n join shipments s on s.id = n.shipment_id join brands b on b.key = s.brand_key
        where n.tenant_id = ${o.tenantId} and n.tms_status = 'open' and n.reason_code = ${o.reason} and n.demo_claimed_at is null
          and b.name in (select jsonb_array_elements_text(${json(o.brands)}::text::jsonb))
          and not exists (select 1 from conversations v where v.shipment_id = s.id)
          and not exists (select 1 from opt_outs x where x.tenant_id = s.tenant_id and x.phone_hash = s.phone_hash)
        order by s.city = 'Mumbai' desc, n.first_import desc, n.ndr_id desc limit 1) free
      where c.id = free.id
      returning c.id, c.ndr_id as tms_ndr_id, c.shipment_id, free.awb, free.city`;
    return row;
  });
}

// No chat was started on it, so it is free again and does not count for the day.
export async function releaseDemoNdr(db: Db, ndrId: string): Promise<void> {
  await db`update ndrs set demo_claimed_at = null where id = ${ndrId}`;
}

export async function demoClaimsSince(db: Db, dayStart: Date): Promise<number> {
  const [row] = await db<{ n: number }>`select count(*)::int as n from ndrs where demo_claimed_at >= ${dayStart}`;
  return row!.n;
}

// The demo chat of an NDR and how many messages its customer has sent.
export async function demoChat(db: Db, ndrId: string): Promise<{ id: string; turns: number } | undefined> {
  const [row] = await db<{ id: string; turns: number }>`
    select c.id, (select count(*)::int from messages m where m.conversation_id = c.id and m.sender = 'customer') as turns
    from conversations c where c.ndr_id = ${ndrId} and c.source = 'demo' order by c.created_at desc limit 1`;
  return row;
}

// Demo chats that still wait: for the TMS to answer a write, and for a reminder or the hand-off.
export async function openDemoWork(db: Db): Promise<{ writes: number; timers: number }> {
  const [row] = await db<{ writes: number; timers: number }>`
    select (select count(*)::int from tms_writes w join conversations c on c.id = w.conversation_id
        where c.source = 'demo' and w.status in ('queued','sending','unknown')) as writes,
      (select count(*)::int from conversations where source = 'demo' and next_action is not null) as timers`;
  return row!;
}

// ---------- another TMS key for our own tenant (scripts/switch-key.ts) ----------

// When the key was last switched, by the database's clock. No row: never.
const KEY_SWITCHED = 'tms_key_switched_at';

export type OwnTenant = { id: string; api_key_hash: string; api_key_enc: string };

export async function ownTenant(db: Db): Promise<OwnTenant | undefined> {
  const [row] = await db<OwnTenant>`select id, api_key_hash, api_key_enc from tenants where kind = 'own'`;
  return row;
}

export async function switchCounts(db: Db, tenantId: string): Promise<{ writes: number; optOutWrites: number; optOuts: number; forgotten: number }> {
  const [row] = await db<{ writes: number; optOutWrites: number; optOuts: number; forgotten: number }>`
    select
      (select count(*)::int from tms_writes where tenant_id = ${tenantId} and kind <> 'opt_out' and status in ('queued','sending','unknown')) as writes,
      (select count(*)::int from tms_writes where tenant_id = ${tenantId} and kind = 'opt_out' and status in ('queued','sending','unknown')) as "optOutWrites",
      (select count(*)::int from opt_outs where tenant_id = ${tenantId}) as "optOuts",
      (select count(*)::int from ndrs n where n.tenant_id = ${tenantId} and n.tms_status = 'open'
         and not exists (select 1 from conversations c where c.ndr_id = n.id)) as forgotten`;
  return row!;
}

// The same row gets the new key, so everything that hangs on the tenant stays, the opt-outs too.
export async function switchTenantKey(db: Db, tenantId: string, key: { hash: string; enc: string }): Promise<void> {
  await db`update tenants set api_key_hash = ${key.hash}, api_key_enc = ${key.enc}, key_status = 'ok' where id = ${tenantId}`;
  await db`
    insert into app_settings (key, value) values (${KEY_SWITCHED}, to_jsonb(now()))
    on conflict (key) do update set value = excluded.value, updated_at = now()`;
}

// Every write that is not final goes to a person, except the opt-outs: those are still sent.
export async function giveOpenWritesToPerson(db: Db, tenantId: string, code: string) {
  return db<{ id: string; shipment_id: string; conversation_id: string | null; kind: WriteKind }>`
    update tms_writes set status = 'needs_human', next_attempt_at = null, last_error = ${code}, finished_at = now()
    where tenant_id = ${tenantId} and kind <> 'opt_out' and status in ('queued','sending','unknown')
    returning id, shipment_id, conversation_id, kind`;
}

// The import starts at page 1 again. An open NDR nobody was contacted about is forgotten: if the new key
// has it, the import saves it again, and if not, neither the demo nor the sync can stumble over it.
export async function startImportAgain(db: Db, tenantId: string): Promise<void> {
  await db`delete from ndrs n where n.tenant_id = ${tenantId} and n.tms_status = 'open' and not exists (select 1 from conversations c where c.ndr_id = n.id)`;
  await db`update sync_state set import_done = false, next_page = 1, last_new_at = null, updated_at = now() where tenant_id = ${tenantId}`;
}

// Open NDRs of the new key, with no chat, whose customer we already dealt with under the old key: the new key
// may list the same people under other parcel numbers. Only failures from before the switch count.
export async function oldCustomerNdrs(db: Db, ndrId: string | null = null): Promise<string[]> {
  const rows = await db<{ id: string }>`
    with k as (select (value #>> '{}')::timestamptz as at from app_settings where key = ${KEY_SWITCHED})
    select n.id from k, ndrs n join shipments s on s.id = n.shipment_id join tenants t on t.id = n.tenant_id
    where t.kind = 'own' and (${ndrId}::uuid is null or n.id = ${ndrId}::uuid) and n.tms_status = 'open'
      and n.first_seen_at >= k.at and (n.first_import or n.attempted_at < k.at)
      and not exists (select 1 from conversations c where c.ndr_id = n.id)
      and exists (select 1 from ndrs o join shipments os on os.id = o.shipment_id
        where os.tenant_id = s.tenant_id and os.phone_hash = s.phone_hash and o.first_seen_at < k.at)`;
  return rows.map((r) => r.id);
}

// ---------- deleting test data (scripts/purge.ts) ----------

export type PurgeKind = 'eval' | 'demo';
// The judges' tenants. One with any other kind of chat would not be theirs alone, so it stays.
const JUDGES = `(select t.id from tenants t where t.kind = 'eval'
  and not exists (select 1 from conversations c where c.tenant_id = t.id and c.source <> 'eval'))`;

export async function purgeCounts(db: Db, kind: PurgeKind): Promise<{ chats: number; messages: number; writes: number; tenants: number }> {
  const [row] = await db.query<{ chats: number; messages: number; writes: number; tenants: number }>(
    `with c as (select id from conversations where source = $1)
     select (select count(*)::int from c) as chats,
       (select count(*)::int from messages where conversation_id in (select id from c)) as messages,
       (select count(*)::int from tms_writes where conversation_id in (select id from c)) as writes,
       (select count(*)::int from tenants where $1 = 'eval' and id in ${JUDGES}) as tenants`, [kind]);
  return row!;
}

// Deletes every chat of this kind with all its rows, and for 'eval' the judges' tenants too. In our own
// tenant the shipment stays, because it is in the TMS: a STOP still counts, and the NDR is closed here, so
// the sync never contacts that customer by itself.
export async function purgeChats(db: Db, kind: PurgeKind): Promise<void> {
  await db.begin(async (tx) => {
    // The timeline is append-only for the app. The lock lasts until this transaction ends, and so does the change.
    await tx`alter table shipment_events disable trigger shipment_events_append_only`;
    const run = (sql: string) => tx.query(sql, [kind]);
    const chats = '(select id from conversations where source = $1)';
    await run(`delete from llm_calls where conversation_id in ${chats}`);
    await run(`delete from shipment_events where conversation_id in ${chats} or write_id in (select id from tms_writes where conversation_id in ${chats})`);
    await run(`delete from tms_writes where conversation_id in ${chats}`);
    await run(`delete from proposals where conversation_id in ${chats}`);
    await run(`delete from messages where conversation_id in ${chats}`);
    await run(`update opt_outs set conversation_id = null where conversation_id in ${chats}`);
    await run(`update ndrs n set tms_status = 'closed' where id in (select ndr_id from conversations where source = $1)
      and not exists (select 1 from conversations c where c.ndr_id = n.id and c.source <> $1)`);
    if (kind === 'demo') await tx`delete from app_settings where key = 'fill_demo'`;
    const judges = kind === 'eval' ? (await tx.query<{ id: string }>(`select id from tenants where id in ${JUDGES}`, [])).map((t) => t.id) : [];
    await run('delete from conversations where source = $1');
    for (const id of judges) {
      await tx`delete from shipment_events where tenant_id = ${id}`;
      await tx`delete from tms_writes where tenant_id = ${id}`;
      await tx`delete from opt_outs where tenant_id = ${id}`;
      await tx`delete from sync_state where tenant_id = ${id}`;
      await tx`delete from shipment_locks where shipment_id in (select id from shipments where tenant_id = ${id})`;
      await tx`delete from ndrs where tenant_id = ${id}`;
      await tx`delete from shipments where tenant_id = ${id}`;
      await tx`delete from tenants where id = ${id}`;
    }
    await tx`alter table shipment_events enable trigger shipment_events_append_only`;
  });
}

// ---------- the timeline ----------

export async function insertEvent(
  db: Db,
  e: {
    tenantId: string; shipmentId: string; conversationId?: string | null; writeId?: string | null;
    type: string; actor: 'tms' | 'customer' | 'agent' | 'human' | 'worker'; opsUserId?: string | null;
    data?: Record<string, unknown>;
  },
): Promise<void> {
  await db`
    insert into shipment_events (tenant_id, shipment_id, conversation_id, write_id, type, actor, ops_user_id, data)
    values (${e.tenantId}, ${e.shipmentId}, ${e.conversationId ?? null}, ${e.writeId ?? null}, ${e.type}, ${e.actor},
      ${e.opsUserId ?? null}, ${json(e.data ?? {})}::text::jsonb)`;
}
