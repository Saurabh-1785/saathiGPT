// The only place that saves an outgoing message (rule 2). In the same transaction it checks again
// that the customer has not opted out and that no person has taken over (section 8.6, last row).
import type { Db } from '../db/client.ts';
import * as q from '../db/queries.ts';
import { noteSeq } from '../live.ts';
import { maskText } from '../read/mask.ts';

export type Outgoing = { key: string; text: string; hasAddress?: boolean };

export async function sendBot(
  db: Db,
  conversationId: string,
  messages: Outgoing[],
  // The one STOP confirmation, saved in the same step as the opt-out (section 11.4).
  opts: { stopConfirmation?: boolean } = {},
): Promise<string[]> {
  if (messages.length === 0) return [];
  let lastSaved = 0;
  const sent = await db.begin(async (tx) => {
    const [c] = await tx<{ state: string; mode: string; tenant_id: string; shipment_id: string; phone_hash: string | null; customer_name: string }>`
      select c.state, c.mode, c.tenant_id, c.shipment_id, s.phone_hash, s.customer_name
      from conversations c join shipments s on s.id = c.shipment_id
      where c.id = ${conversationId} for update of c`;
    if (!c) throw new Error('no such conversation');

    let dropped: 'opted_out' | 'human_mode' | null = null;
    if (!opts.stopConfirmation) {
      if (c.state === 'opted_out' || (await q.isOptedOut(tx, c.tenant_id, c.phone_hash))) dropped = 'opted_out';
      else if (c.mode === 'human') dropped = 'human_mode';
    }
    if (dropped) {
      await q.insertEvent(tx, {
        tenantId: c.tenant_id, shipmentId: c.shipment_id, conversationId, type: 'reply_dropped', actor: 'agent', data: { reason: dropped },
      });
      return [];
    }

    for (const m of messages) {
      const saved = await q.insertMessage(tx, {
        conversationId, sender: 'agent', templateKey: m.key, body: m.text,
        bodyMasked: maskText(m.text, [c.customer_name]), hasAddress: m.hasAddress ?? false,
      });
      await q.insertEvent(tx, {
        tenantId: c.tenant_id, shipmentId: c.shipment_id, conversationId, type: 'message_sent', actor: 'agent',
        data: { template_key: m.key, seq: saved.seq },
      });
      lastSaved = saved.seq;
    }
    return messages.map((m) => m.text);
  });
  // The chat page's next check sees the new seq (src/live.ts).
  if (lastSaved) noteSeq(conversationId, lastSaved);
  return sent;
}
