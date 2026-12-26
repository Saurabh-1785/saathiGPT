// From what the customer said to the next question or proposal (sections 6.3 to 6.5, 8.1 to 8.5).
import { addDays, istDate, weekday } from '../clock.ts';
import type { Action, Draft } from '../db/queries.ts';
import type { ReadResult } from '../read/reader.ts';
import { addressDoubts } from '../read/clauses.ts';
import { allowsAction, type Action as BrandAction } from '../rules/brand.ts';
import { askedDate, isSlotOpen, nextOpenAfter, planBooking, type Plan, slotFromTime, type Slot, type SlotCloses, validDays } from '../rules/dates.ts';
import { cleanAddressText } from '../rules/outgoing.ts';
import { checkPincode, missingAddressParts, pinFailureAction } from '../rules/pincode.ts';
import { formatDay, type Lang, partsText, render, renderLine, slotName, type TemplateKey, type Tone, type Vars } from './templates.ts';

export type Goal = 'reattempt' | 'address' | 'prepaid' | 'rto';
const ORDER: Goal[] = ['address', 'prepaid', 'reattempt'];

export type StepContext = {
  lang: Lang;
  tone: Tone;
  at: Date;
  closes: SlotCloses;
  city: string;
  cod: number | null;
  allowed: string[];
  // GET /v1/pincodes through a cache of served answers; 'unknown' when the TMS cannot answer.
  served: (pincode: string) => Promise<boolean | 'unknown'>;
};

export type Step =
  | { kind: 'ask'; key: string; text: string; pending: string | null; hasAddress?: boolean }
  | { kind: 'confirm'; key: string; text: string; actions: Action[]; hasAddress?: boolean }
  | { kind: 'handoff'; reason: 'pincode_city' | 'pincode_unserviceable' | 'unclear' | 'other' };

// The reasons the TMS gets (section 8.9). The console offers the same three.
export const RTO_REASON = { not_ordered: 'Customer says not ordered', does_not_want: 'Customer does not want it', other: 'Customer refused, other reason' };
const NOTE = 'Booked by customer on chat';
// A house line or landmark longer than this goes to a person. It is never cut.
const MAX_ADDRESS_PART = 200;

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

// What the draft still needs before the bot can ask for a "yes". For the console's draft card.
export function missingDetails(d: Draft): string[] {
  const goals = d.goals ?? [];
  return [
    ...(goals.includes('address') ? missingAddressParts(d) : []),
    ...(goals.includes('reattempt') ? (['date', 'slot'] as const).filter((k) => !d[k]) : []),
  ];
}

// Merges new details into the draft. A new value replaces an old one; a missing one never erases it.
export function mergeRead(draft: Draft, r: ReadResult, at: Date, closes: SlotCloses): { draft: Draft; badPincode?: string } {
  const d: Draft = structuredClone(draft);
  const goals = new Set<Goal>(d.goals ?? []);
  const i = r.intents;

  if (i.includes('refuse')) {
    goals.add('rto');
    d.rto_reason = r.rtoReason === 'none' ? 'other' : r.rtoReason;
  }
  if (i.includes('pay_online')) goals.add('prepaid');
  const a = r.address;
  if (i.includes('fix_address')) goals.add('address');
  if (a && (a.line1 || a.landmark !== undefined || a.pincode)) {
    goals.add('address');
    if (a.line1) d.line1 = a.line1;
    if (a.landmark !== undefined) d.landmark = a.landmark;
    if (a.pincode) d.pincode = a.pincode;
    if (a.unsure) d.unsure_words = [...new Set([...(d.unsure_words ?? []), ...a.unsure])];
  }
  cleanAddress(d);

  dropRejected(d, r, at);
  const slot = slotFromTime({ slot: r.slot, hourFrom: r.hourFrom, hourTo: r.hourTo });
  const hasDay = r.day.type !== 'none';
  if (hasDay || (slot && slot !== 'unclear') || i.includes('reschedule') || i.includes('wants_delivery')) goals.add('reattempt');

  if (hasDay) {
    const plan = planBooking(r.day, { slot: slot === 'unclear' || slot === null ? (d.slot ?? 'none') : slot }, at, closes);
    applyPlan(d, plan);
  } else if (slot && slot !== 'unclear' && slot !== 'any') {
    d.slot = slot;
  }
  d.goals = ORDER.filter((g) => goals.has(g)).concat(goals.has('rto') ? ['rto'] : []);
  return { draft: d, ...(a?.badPincode ? { badPincode: a.badPincode } : {}) };
}

// Also the parts that came from the TMS. A part that was only a link is asked for again: an empty landmark
// would mean that there is none.
function cleanAddress(d: Draft): void {
  for (const part of ['line1', 'landmark'] as const) {
    if (!d[part]) continue;
    const text = cleanAddressText(d[part]);
    if (text) d[part] = text;
    else delete d[part];
  }
}

// "raat ko mat aana" takes back an evening that is already in the draft, such as the one just offered.
function dropRejected(d: Draft, r: ReadResult, at: Date): void {
  for (const no of r.rejected ?? []) {
    const thatDay = no.day !== undefined && d.date !== undefined && askedDate(no.day, istDate(at)) === d.date;
    if (no.day && !thatDay) continue;
    if (no.slot) {
      if (d.slot === no.slot) delete d.slot;
    } else {
      delete d.date;
      delete d.dayNote;
    }
  }
}

function applyPlan(d: Draft, plan: Plan): void {
  if (plan.template === 'ask.day' || plan.template === 'ask.day_slot') return;
  d.date = plan.date;
  if (plan.template === 'ask.slot') {
    if (plan.note) d.dayNote = plan.note;
    else delete d.dayNote;
    return;
  }
  d.slot = plan.slot;
  const notes: Partial<Record<Plan['template'], Draft['dayNote']>> = { 'confirm.too_far': 'too_far', 'confirm.sunday': 'sunday' };
  if (notes[plan.template]) d.dayNote = notes[plan.template];
  else delete d.dayNote;
}

// The re-attempt part: what to ask, or the confirmation template and its date and slot.
function bookingStep(d: Draft, ctx: StepContext): { ask: { key: string; text: string; pending: string } } | { key: TemplateKey; date: string; slot: Slot } {
  const today = istDate(ctx.at);
  const day = d.date ? { type: 'offset' as const, offsetDays: daysBetween(today, d.date) } : { type: 'none' as const };
  const plan = planBooking(day, { slot: d.slot ?? 'none' }, ctx.at, ctx.closes);
  const dayText = (date: string) => formatDay(date, today, ctx.lang);
  switch (plan.template) {
    case 'ask.day_slot':
      return { ask: { key: 'ask.day_slot', text: render('ask.day_slot', ctx.lang), pending: 'day_slot' } };
    case 'ask.day':
      return { ask: { key: 'ask.day', text: render('ask.day', ctx.lang, { slot: slotName(plan.slot, ctx.lang) }), pending: 'day' } };
    case 'ask.slot': {
      const note = plan.note ?? d.dayNote;
      const key = note === 'too_far' ? 'ask.slot_too_far' : note === 'sunday' ? 'ask.slot_sunday' : note === 'today_gone' ? 'ask.slot_today_gone' : 'ask.slot';
      return { ask: { key, text: render(key, ctx.lang, { day: dayText(plan.date) }), pending: 'slot' } };
    }
    default: {
      // A day the rules changed earlier keeps its reason in the confirmation.
      const key: TemplateKey =
        plan.template === 'confirm.reattempt' && d.dayNote === 'too_far' ? 'confirm.too_far'
        : plan.template === 'confirm.reattempt' && d.dayNote === 'sunday' ? 'confirm.sunday'
        : plan.template;
      return { key, date: plan.date, slot: plan.slot };
    }
  }
}

function addressVars(d: Draft, ctx: StepContext): Vars {
  return { line1: d.line1 ?? '', landmark: d.landmark ?? '', city: ctx.city, pincode: d.pincode ?? '' };
}

// The address part: undefined when it is ready, otherwise a question or a hand-off.
async function addressStep(d: Draft, ctx: StepContext): Promise<Step | undefined> {
  if (d.pincode) {
    const served = await ctx.served(d.pincode);
    const check = checkPincode(d.pincode, ctx.city, served);
    if (check === 'pin.other_city' || check === 'pin.not_served' || check === 'pin.wrong_length') {
      const pincode = d.pincode;
      const failures = (d.pin_failures ??= {});
      const action = pinFailureAction(check, failures[check] ?? 0);
      failures[check] = (failures[check] ?? 0) + 1;
      (d.rejected_pincodes ??= []).push(pincode);
      delete d.pincode;
      if (action.action === 'handoff') return { kind: 'handoff', reason: action.reason };
      return { kind: 'ask', key: check, text: render(check, ctx.lang, { pincode, city: ctx.city }), pending: 'pincode' };
    }
  }
  // A word that may be left over from a request is never proposed: that part is asked for again, once.
  // If the customer writes the word again, it belongs to the name.
  const checked = (d.checked_words ??= []);
  for (const part of ['line1', 'landmark'] as const) {
    const doubts = addressDoubts(d[part] ?? '', d.unsure_words).filter((x) => !checked.includes(x));
    if (doubts.length === 0) continue;
    checked.push(...doubts);
    delete d[part];
  }
  const missing = missingAddressParts(d);
  if (missing.length === 0) return undefined;
  if (missing.length === 3) return { kind: 'ask', key: 'ask.address', text: render('ask.address', ctx.lang), pending: 'address' };
  const pending = missing.length === 1 ? missing[0]! : 'address';
  return { kind: 'ask', key: 'ask.missing_address_parts', text: render('ask.missing_address_parts', ctx.lang, { parts: partsText(missing, ctx.lang) }), pending };
}

export function bookingBody(date: string, slot: Slot): Record<string, unknown> {
  return { date, slot, note: NOTE };
}

export function actionLine(action: Action, ctx: StepContext): string {
  const today = istDate(ctx.at);
  const b = action.body as Record<string, string>;
  if (action.kind === 'address') return renderLine('address', ctx.lang, { line1: b.line1!, landmark: b.landmark ?? '', city: b.city!, pincode: b.pincode! });
  if (action.kind === 'prepaid') return renderLine('prepaid', ctx.lang, { cod: String(ctx.cod ?? '') });
  return renderLine('reattempt', ctx.lang, { day: formatDay(b.date!, today, ctx.lang), slot: slotName(b.slot as Slot, ctx.lang) });
}

// What to send next for the goals in the draft.
export async function nextStep(d: Draft, ctx: StepContext, badPincode?: string): Promise<Step | null> {
  const goals = (d.goals ?? []) as Goal[];
  if (goals.length === 0) return null;
  for (const g of goals) if (!allowsAction({ allowedActions: ctx.allowed as BrandAction[] }, g)) return { kind: 'handoff', reason: 'other' };

  if (goals.includes('rto')) {
    if (goals.length > 1) {
      if (d.contradiction) return { kind: 'handoff', reason: 'unclear' };
      d.contradiction = true;
      return { kind: 'ask', key: 'ask.after_no', text: render('ask.after_no', ctx.lang), pending: 'intent' };
    }
    const action: Action = { kind: 'rto', body: { reason: RTO_REASON[d.rto_reason ?? 'other'] } };
    return { kind: 'confirm', key: 'confirm.rto', text: render('confirm.rto', ctx.lang), actions: [action] };
  }

  if (goals.includes('address') && [d.line1, d.landmark].some((part) => (part?.length ?? 0) > MAX_ADDRESS_PART)) return { kind: 'handoff', reason: 'other' };

  if (badPincode) {
    return { kind: 'ask', key: 'pin.wrong_length', text: render('pin.wrong_length', ctx.lang, { pincode: badPincode }), pending: 'pincode' };
  }

  const actions: Action[] = [];
  if (goals.includes('address')) {
    const step = await addressStep(d, ctx);
    if (step) return step;
    const v = addressVars(d, ctx);
    actions.push({ kind: 'address', body: { line1: v.line1, landmark: v.landmark, city: v.city, pincode: v.pincode } });
  }
  if (goals.includes('prepaid')) actions.push({ kind: 'prepaid', body: { mode: 'prepaid' } });

  let booking: { key: TemplateKey; date: string; slot: Slot } | undefined;
  if (goals.includes('reattempt')) {
    const b = bookingStep(d, ctx);
    if ('ask' in b) {
      // An address or prepaid with an unfinished time: the re-attempt is left for after the write.
      if (actions.length && !d.date && !d.slot) d.goals = goals.filter((g) => g !== 'reattempt');
      else return { kind: 'ask', ...b.ask };
    } else {
      booking = b;
      actions.push({ kind: 'reattempt', body: bookingBody(b.date, b.slot) });
    }
  }

  const today = istDate(ctx.at);
  if (actions.length === 1) {
    const [only] = actions;
    if (only!.kind === 'address') {
      return { kind: 'confirm', key: 'confirm.address', text: render('confirm.address', ctx.lang, addressVars(d, ctx), ctx.tone), actions, hasAddress: true };
    }
    if (only!.kind === 'prepaid') return { kind: 'confirm', key: 'confirm.prepaid', text: render('confirm.prepaid', ctx.lang, { cod: String(ctx.cod ?? '') }), actions };
    const vars = { day: formatDay(booking!.date, today, ctx.lang), slot: slotName(booking!.slot, ctx.lang) };
    return { kind: 'confirm', key: booking!.key, text: render(booking!.key, ctx.lang, vars), actions };
  }
  const lines = actions.map((a) => actionLine(a, ctx)).join('\n');
  return { kind: 'confirm', key: 'confirm.multi', text: render('confirm.multi', ctx.lang, { lines: `\n${lines}\n` }), actions, hasAddress: goals.includes('address') };
}

// Section 8.1: a second plain "yes" while collecting. Keep the known part and fill the rest with
// the first valid day or with morning. Only for a missing day or slot.
export function fillWithDefaults(d: Draft, ctx: StepContext): boolean {
  const goals = d.goals ?? ['reattempt'];
  if (goals.includes('address') && missingAddressParts(d).length > 0) return false;
  if (d.date && d.slot) return false;
  const today = istDate(ctx.at);
  if (!d.date) d.date = validDays(ctx.at).find((day) => day > today) ?? addDays(today, 1);
  if (!d.slot) d.slot = (['morning', 'afternoon', 'evening'] as Slot[]).find((s) => isSlotOpen(d.date!, s, ctx.at, ctx.closes)) ?? 'morning';
  d.goals = goals.includes('reattempt') ? goals : [...goals, 'reattempt'];
  return true;
}

// After the TMS refused a date (write.date_gone): the next valid day with the same slot. When the slot
// closed before the booking was sent (`passed`): the next open slot, as section 8.4 says.
export function newDateOffer(rejected: { date: string; slot: Slot }, ctx: StepContext, passed = false): { key: TemplateKey; date: string; slot: Slot } {
  if (passed) return { key: 'confirm.slot_passed', ...nextOpenAfter(rejected.date, rejected.slot, ctx.at, ctx.closes) };
  const days = validDays(ctx.at);
  const date = days.find((d) => d > rejected.date && isSlotOpen(d, rejected.slot, ctx.at, ctx.closes)) ?? days.at(-1)!;
  return { key: weekday(rejected.date) === 0 ? 'confirm.sunday' : 'confirm.too_far', date, slot: rejected.slot };
}
