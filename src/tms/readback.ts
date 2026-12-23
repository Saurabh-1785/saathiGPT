// compareWithTms (section 5.5): did a write we are unsure about reach the TMS?
// Field names and values are from the sandbox (docs/tms-findings.md, "Read-back fields").
import type { WriteKind } from './client.ts';
import { Shipment } from './schemas.ts';

export type Readback = 'match' | 'no_match' | 'cannot_tell';

const PREPAID = new Set(['PREPAID_PENDING', 'PREPAID']);

function normal(text: string): string {
  return text.toLowerCase().replace(/[\s\p{P}]/gu, '');
}

export function compareWithTms(kind: WriteKind, body: Record<string, unknown>, shipment: unknown): Readback {
  const parsed = Shipment.safeParse(shipment);
  if (!parsed.success) return 'cannot_tell';
  const s = parsed.data;

  switch (kind) {
    case 'reattempt': {
      // An RTO after a booking keeps next_attempt, so the status must still say scheduled.
      const same = s.next_attempt?.date === body.date && s.next_attempt?.slot === body.slot;
      return same && s.status === 'REATTEMPT_SCHEDULED' ? 'match' : 'no_match';
    }
    case 'address': {
      if (typeof body.line1 !== 'string' || typeof body.pincode !== 'string') return 'cannot_tell';
      const same = s.address.pincode === body.pincode && normal(s.address.line1) === normal(body.line1);
      return same ? 'match' : 'no_match';
    }
    case 'prepaid':
      if (PREPAID.has(s.payment_mode)) return 'match';
      return s.payment_mode === 'COD' ? 'no_match' : 'cannot_tell';
    case 'rto':
      return s.status === 'RTO_CONFIRMED' ? 'match' : 'no_match';
    case 'opt_out':
      return s.opted_out ? 'match' : 'no_match';
  }
}
