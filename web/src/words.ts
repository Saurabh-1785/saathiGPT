// The console's words for the codes of the API, and its dates. English only: the desk's own tool.
import type { Change, Slot } from './ops-api.ts';

// Each colour has one meaning (section 10.1): red needs a person, amber waits for the TMS, green is
// confirmed, grey is finished. `plain` has no colour: the bot is working on it.
export type Tone = 'red' | 'amber' | 'green' | 'grey' | 'plain';

export const STATE: Record<string, { label: string; tone: Tone }> = {
  opening_sent: { label: 'First message sent', tone: 'plain' },
  reminded: { label: 'Reminder sent', tone: 'plain' },
  collecting: { label: 'Collecting details', tone: 'plain' },
  confirming: { label: 'Waiting for a yes', tone: 'plain' },
  writing: { label: 'Sending to the TMS', tone: 'amber' },
  write_pending: { label: 'Waiting for the TMS', tone: 'amber' },
  offering_slot: { label: 'Updated, slot optional', tone: 'green' },
  resolved: { label: 'Resolved', tone: 'green' },
  needs_human: { label: 'Needs a person', tone: 'red' },
  closed: { label: 'Closed', tone: 'grey' },
  opted_out: { label: 'Opted out', tone: 'grey' },
};

// A chat that waits for a person has left the bot, but nobody has taken it over.
export const handledBy = (c: { state: string; mode: 'agent' | 'human'; holder: string | null }) =>
  c.mode === 'human' ? c.holder : c.state === 'needs_human' ? 'Nobody yet' : 'Bot';

export const WRITE_STATUS: Record<string, { label: string; tone: Tone }> = {
  queued: { label: 'Waiting to be sent', tone: 'amber' },
  sending: { label: 'Sending', tone: 'amber' },
  unknown: { label: 'No clear answer yet, trying again', tone: 'amber' },
  confirmed: { label: 'Confirmed', tone: 'green' },
  rejected: { label: 'Refused by the TMS', tone: 'grey' },
  cancelled: { label: 'Cancelled, never sent', tone: 'grey' },
  needs_human: { label: 'Needs checking', tone: 'red' },
};

export const CONFIRMED_BY: Record<string, string> = {
  response: 'by the first answer',
  retry: 'by a retry with the same key',
  readback: 'by reading the shipment back',
  human: 'by a person who checked the TMS',
};

export const HANDOFF: Record<string, string> = {
  no_reply: 'No reply after reminder',
  customer_asked: 'Customer asked for a person',
  unclear: 'Bot could not understand',
  write_failed: 'TMS change not confirmed',
  change_after_booking: 'Wants a change after booking',
  pincode_unserviceable: 'Pincode not served',
  pincode_city: 'Pincode is in another city',
  already_received: 'Says it already arrived',
  other: 'Bot could not finish',
};

export const CLOSED: Record<string, string> = { abuse: 'Abusive messages', ops_closed: 'Closed by the team', superseded: 'Replaced by a newer chat' };

export const REASON: Record<string, string> = {
  CUSTOMER_NOT_REACHABLE: 'Customer not reachable',
  ADDRESS_ISSUE: 'Address problem',
  FUTURE_DELIVERY_REQUESTED: 'Asked for a later day',
  CUSTOMER_REFUSED: 'Customer refused',
  COD_NOT_READY: 'Cash not ready',
  OTHER: 'Other reason',
};

// Why nobody was contacted (section 10.5), and what the desk can do about it.
export const NOT_CONTACTED: Record<string, { label: string; note: string }> = {
  not_pilot: { label: 'Not a pilot brand', note: 'This brand is not contacted automatically' },
  old_customer: { label: 'Contacted before', note: 'Before the TMS key was changed' },
  limit: { label: 'Open-chat limit reached', note: 'Only for deliveries of the first import' },
  opted_out: { label: 'Opted out', note: 'Said STOP. Cannot be contacted.' },
  waiting: { label: 'Waiting for the next check', note: 'Starts by itself within 6 hours' },
};

export const LANGUAGE: Record<string, string> = { en: 'English', hinglish: 'Hinglish', hi: 'Hindi', ta: 'Tamil' };
export const OUTCOME: Record<string, string> = {
  reattempt: 'Re-attempt', address_updated: 'Address updated', prepaid: 'Prepaid', rto: 'RTO', opted_out: 'Opted out', none: 'No outcome yet',
};
export const SOURCE: Record<string, string> = { live: 'Live', demo: 'Demo (simulated)', eval: 'Test hook' };
export const DETAIL: Record<string, string> = { line1: 'House number and area', landmark: 'Landmark', pincode: 'Pincode', date: 'Day', slot: 'Slot' };
export const GOAL: Record<string, string> = { reattempt: 'Re-attempt', address: 'New address', prepaid: 'Online payment', rto: 'Return to sender' };
export const PAYMENT: Record<string, string> = { COD: 'Cash on delivery', PREPAID_PENDING: 'Online, link sent by the TMS', PREPAID: 'Prepaid' };

export const say = (words: Record<string, string>, code: string | null | undefined): string => (code ? (words[code] ?? code.replaceAll('_', ' ').toLowerCase()) : '');

const DAY = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
const FULL = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata' });

const CLOCK = new Intl.DateTimeFormat('en-GB', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata' });

export const clockTime = (iso: string): string => CLOCK.format(new Date(iso));
// A delivery date, YYYY-MM-DD, as "Thu 24 Dec".
export const dayText = (date: string): string => DAY.format(new Date(`${date}T12:00:00Z`)).replace(',', '');
export const fullTime = (iso: string): string => `${FULL.format(new Date(iso))}, Indian time`;

// "12 min ago", or with `bare` the length alone: "12 min".
export function ago(iso: string, nowMs: number, bare = false): string {
  const min = Math.floor((nowMs - Date.parse(iso)) / 60_000);
  if (min < 1 && !bare) return 'just now';
  return bare ? spanOf(min) : `${spanOf(min)} ago`;
}

export function spanOf(min: number): string {
  if (min < 1) return 'under 1 min';
  if (min < 60) return `${min} min`;
  return min < 24 * 60 ? `${Math.floor(min / 60)} h ${min % 60} min` : `${Math.floor(min / 1440)} d ${Math.floor((min % 1440) / 60)} h`;
}

export const slotText = (b: { date: string; slot: Slot | string }): string => `${dayText(b.date)}, ${b.slot}`;

export function changeText(c: { kind: Change['kind'] | 'opt_out'; body: Record<string, string> }): string {
  const b = c.body;
  if (c.kind === 'reattempt') return `Re-attempt, ${slotText({ date: b.date!, slot: b.slot! })}`;
  if (c.kind === 'address') return `New address: ${[b.line1, b.landmark, b.city, b.pincode].filter(Boolean).join(', ')}`;
  if (c.kind === 'prepaid') return 'Switch to prepaid';
  return c.kind === 'rto' ? `Return to sender: ${b.reason}` : 'Opt-out from messages';
}
