// One timeline event in plain words (section 10.4), and the TMS answers of one write.
import type { TimelineEvent, Write } from './ops-api.ts';
import { CLOSED, GOAL, HANDOFF, REASON, say, STATE, type Tone, WRITE_STATUS } from './words.ts';

// `quote` is what somebody wrote or was asked.
export type Line = { title: string; quote?: string; note?: string; tone?: Tone };

const HOW: Record<string, string> = { poll: 'Found by the regular check of the TMS', webhook: 'Sent by the TMS', demo: 'Made on the demo page', eval: 'Read for the test hook' };

const INTENT: Record<string, string> = {
  confirm_yes: 'yes', confirm_no: 'no', reschedule: 'wants a day or time', pay_online: 'wants to pay online', refuse: 'does not want the parcel',
  fix_address: 'gives an address', wants_delivery: 'wants the delivery', opt_out: 'stop messages', stop_or_cancel_unclear: 'stop messages, or cancel the parcel', want_human: 'wants a person', ask_money: 'asks for money off or back',
  already_received: 'says it arrived', courier_never_came: 'says the courier never came', ask_order: 'asks which order', off_topic: 'off topic', abuse: 'abuse', greeting: 'greeting', unclear: 'unclear', ask_bot: 'asks if this is a bot',
};

function botMessage(key: string): string {
  if (key.startsWith('open.')) return 'Bot sent the first message';
  if (key === 'reminder') return 'Bot sent the one reminder';
  if (key.includes('confirm.')) return 'Bot asked for a yes';
  if (key.startsWith('done.')) return 'Bot told the customer it is done';
  if (key === 'write.noted') return 'Bot said it is noted, not confirmed yet';
  if (key === 'reply.are_you_a_bot') return 'Bot said it is an automated assistant';
  if (key.endsWith('handoff.customer')) return 'Bot said the team will reply';
  if (key === 'stop.done') return 'Bot confirmed that messages stop';
  return key.startsWith('ask.') || key.startsWith('pin.') || key === 'open_question' ? 'Bot asked' : 'Bot replied';
}

// The reason saved with a retry: "500 server", "409 CONFLICT", "timeout".
export function answerText(reason: string | null | undefined): string {
  if (!reason) return 'no clear answer';
  const named: Record<string, string> = {
    timeout: 'timeout', network: 'connection lost', refused: 'connection refused', rate_limited: 'HTTP 429, asked to wait', restart: 'the app restarted', key_rejected: 'TMS key refused',
    DATE_PASSED: 'not sent, too late for that time', key_switched: 'the TMS key was changed',
  };
  if (named[reason]) return named[reason];
  const [status, code] = reason.split(' ');
  return /^\d{3}$/.test(status!) ? `HTTP ${status}${code && code !== 'server' ? ` ${code}` : ''}` : reason.replaceAll('_', ' ');
}

export function describe(e: TimelineEvent): Line {
  const d = e.data;
  const who = e.by ?? 'The team';
  const quote = e.text ?? undefined;
  switch (e.type) {
    case 'ndr_received':
      return { title: `Delivery attempt ${d.attempt} failed: ${say(REASON, d.reason).toLowerCase()}`, ...(d.remark ? { quote: d.remark } : {}), note: HOW[d.how] };
    case 'message_sent':
      return { title: e.actor === 'human' ? `${who} wrote` : botMessage(String(d.template_key ?? '')), quote };
    case 'message_received':
      return { title: 'Customer wrote', quote };
    case 'message_read':
      return { title: `Bot read it as: ${(d.intents as string[] | undefined)?.map((i) => INTENT[i] ?? i.replaceAll('_', ' ')).join(', ') || 'unclear'}` };
    case 'proposal_made':
      return { title: `${who} entered a change`, note: (d.kinds as string[] | undefined)?.map((k) => say(GOAL, k)).join(', ') };
    case 'customer_confirmed':
      return { title: 'Customer said yes to', quote };
    case 'customer_declined':
      return { title: 'Customer said no to', quote };
    case 'tms_write_started':
      return { title: 'Change sent to the TMS' };
    case 'tms_write_retry':
      return d.reason === 'restart'
        ? { title: 'The app restarted while sending, so this change is checked again' }
        : { title: `Try ${d.try}: sent again with the same key`, note: `Answer before: ${answerText(d.reason)}` };
    case 'tms_readback':
      return {
        title: { match: 'Read the shipment back: the change is in the TMS', no_match: 'Read the shipment back: the change is not in the TMS' }[String(d.result)]
          ?? 'Read the shipment back: could not tell',
      };
    case 'tms_write_confirmed':
      return d.confirmed_by === 'human'
        ? { title: `${who} checked: the change is in the TMS`, note: d.note, tone: 'green' }
        : { title: 'The TMS confirmed the change', tone: 'green' };
    case 'tms_write_rejected':
      if (d.code === 'DATE_PASSED') return { title: 'Not sent: the booked time had already passed' };
      return e.actor === 'human' ? { title: `${who} checked: the change is not in the TMS`, note: d.note } : { title: 'The TMS refused the change', note: answerText(`${d.status} ${d.code}`) };
    case 'tms_write_failed':
      return { title: 'Could not find out if the TMS has the change. A person must check.', tone: 'red', ...(d.reason === 'key_switched' ? { note: 'The TMS key was changed before the TMS confirmed it' } : {}) };
    case 'tms_write_cancelled':
      return { title: 'Change cancelled before it was sent', note: d.reason === 'earlier_step_failed' ? 'The change before it failed' : 'The customer chose something newer' };
    case 'handed_to_ops':
      return { title: 'Passed to a person', note: say(HANDOFF, d.reason), tone: 'red' };
    case 'human_took_over':
      return { title: `${who} took the chat over` };
    case 'human_handed_back':
      return { title: `${who} handed the chat back to the bot`, note: STATE[d.state]?.label };
    case 'phone_viewed':
      return { title: `${who} looked at the phone number` };
    case 'reply_dropped':
      return { title: 'A bot reply was not sent', note: d.reason === 'opted_out' ? 'The customer said STOP' : 'A person has the chat' };
    case 'customer_opted_out':
      return { title: e.actor === 'tms' ? 'The TMS says this customer opted out' : 'Customer said STOP. No more messages.' };
    case 'conversation_closed':
      return { title: e.by ? `${e.by} closed the chat` : `Chat closed: ${say(CLOSED, d.reason).toLowerCase()}`, note: d.note };
    case 'conversation_reopened':
      return { title: 'Chat opened again: the customer asked for something' };
    default:
      return { title: e.type.replaceAll('_', ' ') };
  }
}

// How a write stands. A booking whose time passed before it was sent is `rejected` too, by us.
export const statusOf = (w: Pick<Write, 'status' | 'last_error'>) =>
  w.status === 'rejected' && w.last_error === 'DATE_PASSED' ? { label: 'Not sent, too late for that time', tone: 'grey' as const } : WRITE_STATUS[w.status] ?? { label: w.status, tone: 'plain' as const };

// What the TMS answered to each try of one write, in order (section 10.4, "HTTP results").
export function answersOf(write: Write, events: TimelineEvent[]): string[] {
  const mine = events.filter((e) => e.write === write.id);
  const answers = mine.filter((e) => e.type === 'tms_write_retry' && e.data.reason !== 'restart').map((e) => answerText(e.data.reason));
  if (write.confirmed_by === 'response' || write.confirmed_by === 'retry') answers.push('HTTP 200');
  else if (write.last_error !== 'DATE_PASSED' && (write.last_error || write.last_http)) answers.push(answerText(write.last_http ? `${write.last_http} ${write.last_error ?? ''}`.trim() : write.last_error));
  return answers;
}
