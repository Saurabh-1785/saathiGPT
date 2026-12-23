// Shapes of TMS responses, as the sandbox returned them on 23 December (docs/tms-findings.md).
// Extra fields are kept, so a new field in the TMS does not break us.
import { z } from 'zod';

const Address = z.looseObject({
  line1: z.string(),
  landmark: z.string().nullish(),
  city: z.string(),
  pincode: z.string(),
});

export const Ndr = z.looseObject({
  ndr_id: z.string(),
  awb: z.string(),
  brand: z.string(),
  reason_code: z.string(),
  courier_remark: z.string().nullish(),
  attempt_no: z.number().int().nullish(),
  attempted_at: z.string(),
  payment_mode: z.string().nullish(),
  cod_amount: z.number().nullish(),
  customer: z.looseObject({
    name: z.string(),
    phone: z.string(),
    preferred_language: z.string().nullish(),
  }),
  address: Address,
  items: z.array(z.looseObject({ name: z.string(), qty: z.number().nullish() })).nullish(),
  // Only present on `GET /v1/ndr?awb=`.
  status: z.enum(['open', 'closed']).optional(),
});
export type Ndr = z.infer<typeof Ndr>;

export const NdrPage = z.looseObject({
  data: z.array(Ndr),
  page: z.number(),
  per_page: z.number(),
  total: z.number(),
  next_page: z.number().nullable(),
});
export type NdrPage = z.infer<typeof NdrPage>;

// `GET /v1/shipments/{awb}`, and the body of every successful write (which has no timeline).
export const Shipment = z.looseObject({
  awb: z.string(),
  status: z.string(),
  payment_mode: z.string(),
  address: Address,
  next_attempt: z.object({ date: z.string(), slot: z.string() }).nullable(),
  opted_out: z.boolean(),
  payment_link: z.string().nullish(),
  timeline: z.array(z.looseObject({ at: z.string(), event: z.string(), detail: z.string().nullish() })).optional(),
});
export type Shipment = z.infer<typeof Shipment>;

export const Pincode = z.looseObject({
  pincode: z.string(),
  valid: z.boolean(),
  serviceable: z.boolean(),
});
export type Pincode = z.infer<typeof Pincode>;

export const ErrorBody = z.object({
  error: z.object({ code: z.string(), message: z.string().optional() }),
});
