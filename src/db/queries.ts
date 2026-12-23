// Every SQL statement of the app, one function each (except metrics.sql).
import { createHash } from 'node:crypto';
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
  },
): Promise<string | null> {
  const [row] = await db<{ id: string }>`
    insert into ndrs (tenant_id, shipment_id, ndr_id, reason_code, courier_remark, attempt_no, attempted_at, tms_status, source)
    values (${n.tenantId}, ${n.shipmentId}, ${n.ndrId}, ${n.reasonCode}, ${n.courierRemark ?? null}, ${n.attemptNo ?? 1},
      ${n.attemptedAt}, ${n.tmsStatus ?? 'open'}, ${n.source})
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
export async function acceptProposal(
  db: Db,
  a: { conversationId: string; proposalId: string; messageId: string },
): Promise<WriteRow[]> {
  return db.begin(async (tx) => {
    const [conv] = await tx<{ tenant_id: string; shipment_id: string }>`
      select tenant_id, shipment_id from conversations where id = ${a.conversationId} for update`;
    const [proposal] = await tx<{ actions: Action[] }>`
      update proposals set status = 'accepted', decided_at = now(), accepted_message_id = ${a.messageId}
      where id = ${a.proposalId} and conversation_id = ${a.conversationId} and status = 'open'
      returning actions`;
    if (!conv || !proposal) return [];

    const writes: WriteRow[] = [];
    for (const [i, action] of proposal.actions.entries()) {
      const [w] = await tx<WriteRow>`
        insert into tms_writes (tenant_id, shipment_id, conversation_id, proposal_id, kind, step, body, body_hash)
        values (${conv.tenant_id}, ${conv.shipment_id}, ${a.conversationId}, ${a.proposalId}, ${action.kind}, ${i + 1},
          ${json(action.body)}::text::jsonb, ${bodyHash(action.body)})
        returning id, shipment_id, kind, step, body, status, attempts`;
      writes.push(w!);
    }
    await tx`update conversations set state = 'writing', updated_at = now() where id = ${a.conversationId}`;
    await insertEvent(tx, {
      tenantId: conv.tenant_id, shipmentId: conv.shipment_id, conversationId: a.conversationId,
      type: 'customer_confirmed', actor: 'customer', data: { proposal_id: a.proposalId },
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

export async function markWriteSending(db: Db, writeId: string, fence: number): Promise<void> {
  await db`
    update tms_writes
    set status = 'sending', attempts = attempts + 1, lock_fence = ${fence}, first_sent_at = coalesce(first_sent_at, now())
    where id = ${writeId}`;
}

export async function cancelWrite(db: Db, writeId: string): Promise<void> {
  await db`update tms_writes set status = 'cancelled', finished_at = now() where id = ${writeId}`;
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
