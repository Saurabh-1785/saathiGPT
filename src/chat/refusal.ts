// Why something a console user asked for is not done. The code is the API's error code (section 9.1).
import type { Db } from '../db/client.ts';
import * as q from '../db/queries.ts';
import type { OpsUser } from '../session.ts';

export type RefusalCode =
  | 'not_found' | 'not_allowed' | 'already_taken' | 'wrong_state' | 'write_in_progress' | 'opted_out'
  | 'conversation_superseded' | 'blocked_text' | 'invalid_date' | 'invalid_pincode' | 'tms_unavailable';

export class Refusal extends Error {
  readonly code: RefusalCode;

  constructor(code: RefusalCode, message: string) {
    super(message);
    this.code = code;
  }
}

export const optedOut = () => new Refusal('opted_out', 'This customer said STOP. No message or change can be sent.');
export const superseded = () => new Refusal('conversation_superseded', 'A newer chat was started for this shipment.');
export const inProgress = () => new Refusal('write_in_progress', 'A change for this shipment is still waiting for the TMS.');

// The chat, locked in the caller's transaction, if this user may write in it now: the customer has
// not opted out, and this user has taken the chat over. Every ops message and TMS write starts here.
export async function heldChat(tx: Db, conversationId: string, user: OpsUser): Promise<q.LockedChat> {
  const c = await q.lockedChat(tx, conversationId);
  if (!c) throw new Refusal('not_found', 'Not found.');
  if (c.opted_out) throw optedOut();
  if (c.close_reason === 'superseded') throw superseded();
  if (c.mode !== 'human') throw new Refusal('wrong_state', 'Take over the chat first.');
  if (c.assigned_to !== user.id) throw new Refusal('not_allowed', `${c.holder} has this chat.`);
  return c;
}
