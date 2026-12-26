// Saves one NDR once (section 3.1, step 3). Webhook, polling, the demo page and the test hook all
// come here; `unique (tenant_id, ndr_id)` means a second delivery of the same NDR changes nothing.
// Then the four start gates of step 4 decide whether the customer gets a first message.
import { normalPhone } from '../crypto.ts';
import type { Db } from '../db/client.ts';
import * as q from '../db/queries.ts';
import type { Ndr } from '../tms/schemas.ts';

const REASONS = new Set(['CUSTOMER_NOT_REACHABLE', 'ADDRESS_ISSUE', 'FUTURE_DELIVERY_REQUESTED', 'CUSTOMER_REFUSED', 'COD_NOT_READY']);
const LANGUAGES = new Set(['en', 'hi', 'ta']);

export type Ingested = { shipmentId: string; ndrId: string; isNew: boolean };

export function brandKey(name: string): string {
  return name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'unknown';
}

export const phoneToShow = (phone: string): string => normalPhone(phone) ?? phone;

// '91******21': the only form of the phone the console shows.
export function maskPhone(phone: string): string {
  const d = phone.replace(/\D/g, '');
  return d.length >= 4 ? `${d.slice(0, 2)}${'*'.repeat(Math.max(0, d.length - 4))}${d.slice(-2)}` : '****';
}

export async function ingestNdr(
  db: Db,
  deps: { hashPhone: (phone: string, awb: string) => string | null; encrypt: (text: string) => string; pilotBrands: string[] },
  tenantId: string,
  ndr: Ndr,
  source: 'poll' | 'webhook' | 'eval' | 'demo',
  // Saved by the first import, so MAX_AUTO_OPEN counts for it (section 3.1, step 4).
  firstImport = false,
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
      // Only "Show phone" in the console ever decrypts it (section 11.1).
      phoneEnc: deps.encrypt(phoneToShow(ndr.customer.phone)),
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
      attemptNo: ndr.attempt_no ?? 1, attemptedAt: new Date(ndr.attempted_at), tmsStatus: ndr.status === 'closed' ? 'closed' : 'open', source, firstImport,
    });
    if (!newId) return { shipmentId, ndrId: (await q.findNdrId(tx, tenantId, ndr.ndr_id))!, isNew: false };
    await q.insertEvent(tx, {
      tenantId, shipmentId, type: 'ndr_received', actor: 'tms',
      data: { reason, remark: ndr.courier_remark ?? null, attempt: ndr.attempt_no ?? 1, how: source },
    });
    return { shipmentId, ndrId: newId, isNew: true };
  });
}

// Section 3.1, step 4. `maxOpen` is MAX_AUTO_OPEN during the first import, and null afterwards:
// an NDR that arrives later is never held back by it.
export async function mayContact(db: Db, ids: { tenantId: string; shipmentId: string; ndrId: string }, maxOpen: number | null): Promise<boolean> {
  const g = await q.contactGate(db, ids);
  if (!g.auto_contact || g.opted_out || g.live_for_ndr) return false;
  if (maxOpen !== null && g.live_open >= maxOpen) return false;
  // After a change of the TMS key, nobody is contacted again about a failure from before it.
  return (await q.oldCustomerNdrs(db, ids.ndrId)).length === 0;
}
