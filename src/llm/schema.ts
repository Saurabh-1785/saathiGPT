// Section 7.6: the JSON schema sent to the model, the Zod check of its answer, and the
// step from labels to a ReadResult, with the 8.1 rule for confirm_yes.
import { z } from 'zod';
import type { Intent, ReadResult } from '../read/reader.ts';

const INTENTS = [
  'confirm_yes', 'confirm_no', 'reschedule', 'wants_delivery', 'fix_address', 'pay_online', 'refuse',
  'opt_out', 'stop_or_cancel_unclear', 'ask_money', 'want_human', 'already_received', 'courier_never_came',
  'ask_order', 'abuse', 'off_topic', 'greeting', 'unclear',
] as const satisfies readonly Intent[];
const LANGUAGES = ['en', 'hinglish', 'hi', 'ta', 'other', 'unclear'] as const;
const DAY_TYPES = ['none', 'offset', 'weekday', 'calendar', 'any', 'now'] as const;
const WEEKDAYS = ['none', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'] as const;
const SLOTS = ['none', 'morning', 'afternoon', 'evening', 'any'] as const;
const RTO_REASONS = ['none', 'not_ordered', 'does_not_want', 'other'] as const;

const nullableInt = { type: ['integer', 'null'] };

export const LABEL_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['language', 'intents', 'day', 'slot', 'hour_from', 'hour_to', 'rto_reason', 'address_present', 'confidence'],
  properties: {
    language: { type: 'string', enum: [...LANGUAGES] },
    intents: { type: 'array', items: { type: 'string', enum: [...INTENTS] } },
    day: {
      type: 'object',
      additionalProperties: false,
      required: ['type', 'offset_days', 'weekday', 'day_of_month', 'month'],
      properties: {
        type: { type: 'string', enum: [...DAY_TYPES] },
        offset_days: nullableInt,
        weekday: { type: 'string', enum: [...WEEKDAYS] },
        day_of_month: nullableInt,
        month: nullableInt,
      },
    },
    slot: { type: 'string', enum: [...SLOTS] },
    hour_from: nullableInt,
    hour_to: nullableInt,
    rto_reason: { type: 'string', enum: [...RTO_REASONS] },
    address_present: { type: 'boolean' },
    confidence: { type: 'string', enum: ['high', 'low'] },
  },
};

const hour = z.number().int().min(0).max(23).nullable();

const labels = z.strictObject({
  language: z.enum(LANGUAGES),
  intents: z.array(z.enum(INTENTS)).min(1).max(4),
  day: z.strictObject({
    type: z.enum(DAY_TYPES),
    offset_days: z.number().int().min(0).nullable(),
    weekday: z.enum(WEEKDAYS),
    day_of_month: z.number().int().min(1).max(31).nullable(),
    month: z.number().int().min(1).max(12).nullable(),
  }).refine((d) => (d.type !== 'offset' || d.offset_days !== null)
    && (d.type !== 'weekday' || d.weekday !== 'none')
    && (d.type !== 'calendar' || d.day_of_month !== null), 'the field for day.type is missing'),
  slot: z.enum(SLOTS),
  hour_from: hour,
  hour_to: hour,
  rto_reason: z.enum(RTO_REASONS),
  address_present: z.boolean(),
  confidence: z.enum(['high', 'low']),
});

export type Labels = z.infer<typeof labels>;

function lowerStrings(v: unknown): unknown {
  if (typeof v === 'string') return v.toLowerCase();
  if (Array.isArray(v)) return v.map(lowerStrings);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, lowerStrings(x)]));
  return v;
}

// Null when the text is not JSON or fails any check. Every string in the answer is an enum value.
export function parseLabels(content: string): Labels | null {
  let raw: unknown;
  try {
    raw = JSON.parse(content);
  } catch {
    return null;
  }
  const r = labels.safeParse(lowerStrings(raw));
  return r.success ? r.data : null;
}

function readDay(d: Labels['day']): ReadResult['day'] {
  if (d.type === 'offset') return { type: 'offset', offsetDays: d.offset_days! };
  if (d.type === 'weekday') return { type: 'weekday', weekday: d.weekday as Exclude<Labels['day']['weekday'], 'none'> };
  if (d.type === 'calendar') return { type: 'calendar', dayOfMonth: d.day_of_month!, ...(d.month !== null ? { month: d.month } : {}) };
  return { type: d.type };
}

// Section 8.1: Sarvam's confirm_yes is a plain yes only if it is the only intent, the confidence
// is high, and the message gives no day, slot or address. A yes with a day or time is a yes with
// new details; any other doubtful yes is unclear. Either way it can no longer accept a proposal alone.
function gateYes(r: ReadResult): Intent[] {
  const i = [...new Set(r.intents)];
  if (!i.includes('confirm_yes') || i.length > 1) return i;
  const when = r.day.type !== 'none' || r.slot !== 'none' || r.hourFrom !== undefined || r.hourTo !== undefined;
  if (when) return [...i, 'reschedule'];
  if (r.confidence === 'low' || r.addressPresent) return [...i, 'unclear'];
  return i;
}

export function toReadResult(l: Labels): ReadResult {
  const r: ReadResult = {
    source: 'llm',
    language: l.language,
    intents: l.intents,
    day: readDay(l.day),
    slot: l.slot,
    ...(l.hour_from !== null ? { hourFrom: l.hour_from } : {}),
    ...(l.hour_to !== null ? { hourTo: l.hour_to } : {}),
    rtoReason: l.rto_reason,
    addressPresent: l.address_present,
    confidence: l.confidence,
  };
  return { ...r, intents: gateYes(r) };
}
