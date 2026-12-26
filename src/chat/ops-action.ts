// What a console user asks for (section 9.7, action bodies), checked by the bot's own rules for dates,
// Sundays, slots and pincodes (sections 8.2 to 8.5), and turned into the body the TMS gets.
import { z } from 'zod';
import type { Action, ChatContext } from '../db/queries.ts';
import { allowsAction, type Action as BrandAction } from '../rules/brand.ts';
import { isSlotOpen, SLOTS } from '../rules/dates.ts';
import { checkPincode, isPincode, NOT_A_PINCODE } from '../rules/pincode.ts';
import { RTO_REASON, type StepContext } from './proposals.ts';
import { Refusal } from './refusal.ts';

const replace = z.boolean().optional();
const UP_TO_200 = 'Write at most 200 characters.';

export const OpsActionBody = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('reattempt'), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Choose a day.'), slot: z.enum(SLOTS, 'Choose a slot.'),
    note: z.string().trim().max(200, UP_TO_200).optional(), replace,
  }),
  z.strictObject({
    kind: z.literal('address'), line1: z.string().trim().min(1, 'Write the address.').max(200, UP_TO_200),
    landmark: z.string().trim().max(200, UP_TO_200).default(''), pincode: z.string().trim(), replace,
  }),
  z.strictObject({ kind: z.literal('prepaid'), replace }),
  z.strictObject({ kind: z.literal('rto'), reason: z.enum(Object.values(RTO_REASON), 'Choose a reason.'), replace }),
]);
export type OpsAction = z.input<typeof OpsActionBody>;

// Section 8.5. Also asked by the form when the pincode field loses focus, before anything is sent.
export async function assertPincode(pincode: string, city: string, served: StepContext['served']): Promise<void> {
  const check = checkPincode(pincode, city, isPincode(pincode) ? await served(pincode) : false);
  if (check === 'unchecked') throw new Refusal('tms_unavailable', 'The TMS could not check this pincode. Try again in a minute.');
  if (check === 'pin.wrong_length') throw new Refusal('invalid_pincode', NOT_A_PINCODE);
  if (check === 'pin.other_city') throw new Refusal('invalid_pincode', `This pincode is not in ${city}.`);
  if (check === 'pin.not_served') throw new Refusal('invalid_pincode', 'We do not deliver to this pincode.');
}

// Throws a Refusal when a rule says no. Nothing is saved or sent here.
export async function checkedAction(body: OpsAction, c: ChatContext, step: StepContext): Promise<Action> {
  switch (body.kind) {
    case 'reattempt':
      if (!isSlotOpen(body.date, body.slot, step.at, step.closes)) {
        throw new Refusal('invalid_date', 'The day must be today to 3 days ahead, not a Sunday, with the slot still open.');
      }
      return { kind: 'reattempt', body: { date: body.date, slot: body.slot, note: body.note || 'Booked by the Dellivery team' } };

    case 'address':
      await assertPincode(body.pincode, c.city, step.served);
      return { kind: 'address', body: { line1: body.line1, landmark: body.landmark ?? '', city: c.city, pincode: body.pincode } };

    case 'prepaid':
      if (!allowsAction({ allowedActions: c.allowed_actions as BrandAction[] }, 'prepaid')) {
        throw new Refusal('wrong_state', `${c.brand_name} does not allow online payment.`);
      }
      return { kind: 'prepaid', body: { mode: 'prepaid' } };

    case 'rto':
      return { kind: 'rto', body: { reason: body.reason } };
  }
}

// proposals.confirm_text: in words, what the person asked for.
export function actionText(a: Action): string {
  const b = a.body as Record<string, string>;
  if (a.kind === 'reattempt') return `Re-attempt on ${b.date}, ${b.slot}`;
  if (a.kind === 'address') return `New address: ${[b.line1, b.landmark, b.city, b.pincode].filter(Boolean).join(', ')}`;
  return a.kind === 'prepaid' ? 'Switch to prepaid' : `Return to sender: ${b.reason}`;
}
