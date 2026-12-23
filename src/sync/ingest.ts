// Saves one NDR once (section 3.1, step 3). Webhook, polling and the test hook all come here;
// `unique (tenant_id, ndr_id)` means a second delivery of the same NDR changes nothing.
// Task 12 adds the start gates and the poll.
import type { Db } from '../db/client.ts';
import * as q from '../db/queries.ts';
import type { Ndr } from '../tms/schemas.ts';

const REASONS = new Set(['CUSTOMER_NOT_REACHABLE', 'ADDRESS_ISSUE', 'FUTURE_DELIVERY_REQUESTED', 'CUSTOMER_REFUSED', 'COD_NOT_READY']);
const LANGUAGES = new Set(['en', 'hi', 'ta']);

export type Ingested = { shipmentId: string; ndrId: string; isNew: boolean };

export function brandKey(name: string): string {
  return name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'unknown';
}

// '91******21': the only form of the phone the console shows.
export function maskPhone(phone: string): string {
  const d = phone.replace(/\D/g, '');
  return d.length >= 4 ? `${d.slice(0, 2)}${'*'.repeat(Math.max(0, d.length - 4))}${d.slice(-2)}` : '****';
}

export async function ingestNdr(
  db: Db,
  deps: { hashPhone: (phone: string, awb: string) => string | null; pilotBrands: string[] },
  tenantId: string,
  ndr: Ndr,
  source: 'poll' | 'webhook' | 'eval' | 'demo',
): Promise<Ingested> {
  return db.begin(async (tx) => {
    const key = await q.upsertBrandByName(tx, {
      key: brandKey(ndr.brand),
      name: ndr.brand,
      autoContact: deps.pilotBrands.includes(ndr.brand),
    });
    const shipmentId = await q.upsertShipment(tx, {
      tenantId,
      awb: ndr.awb,
      brandKey: key,
      customerName: ndr.customer.name,
      phoneHash: deps.hashPhone(ndr.customer.phone, ndr.awb),
      phoneMasked: maskPhone(ndr.customer.phone),
      preferredLanguage: ndr.customer.preferred_language && LANGUAGES.has(ndr.customer.preferred_language) ? ndr.customer.preferred_language : null,
      line1: ndr.address.line1,
      landmark: ndr.address.landmark ?? null,
      city: ndr.address.city,
      pincode: ndr.address.pincode,
      itemName: ndr.items?.[0]?.name ?? null,
      codAmount: ndr.cod_amount ?? null,
      paymentMode: ndr.payment_mode ?? 'COD',
    });
    const reason = REASONS.has(ndr.reason_code) ? ndr.reason_code : 'OTHER';
    const newId = await q.insertNdr(tx, {
      tenantId, shipmentId, ndrId: ndr.ndr_id, reasonCode: reason, courierRemark: ndr.courier_remark ?? null,
      attemptNo: ndr.attempt_no ?? 1, attemptedAt: new Date(ndr.attempted_at), tmsStatus: ndr.status === 'closed' ? 'closed' : 'open', source,
    });
    if (!newId) return { shipmentId, ndrId: (await q.findNdrId(tx, tenantId, ndr.ndr_id))!, isNew: false };
    await q.insertEvent(tx, {
      tenantId, shipmentId, type: 'ndr_received', actor: 'tms',
      data: { reason, remark: ndr.courier_remark ?? null, attempt: ndr.attempt_no ?? 1, how: source },
    });
    return { shipmentId, ndrId: newId, isNew: true };
  });
}
