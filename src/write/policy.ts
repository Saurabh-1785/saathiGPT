// What a newer "yes" may do, given the shipment's earlier writes (sections 5.6 and 8.8).
// Pure: no database, no clock. The write service runs it inside the transaction that accepts the "yes".
import type { Action, WriteKind } from '../db/queries.ts';

export type ChangePolicy = {
  second_reattempt: 'auto' | 'human';
  rto_after_reattempt: 'auto' | 'human';
  // recent: automatic for RTO_RECENT_MS after the RTO was confirmed, then a person.
  reattempt_after_rto: 'auto' | 'human' | 'recent';
  second_address: 'auto' | 'human';
};

// The values chosen after the sandbox tests on 23 December (section 4.4).
export const DEFAULT_POLICY: ChangePolicy = {
  second_reattempt: 'auto',
  rto_after_reattempt: 'auto',
  reattempt_after_rto: 'recent',
  second_address: 'auto',
};

export const RTO_RECENT_MS = 30 * 60 * 1000;

export type PastWrite = {
  id: string;
  kind: WriteKind;
  body: Record<string, unknown>;
  status: string;
  attempts: number;
  finished_at: Date | null;
  created_at: Date;
};

export type Decision =
  | { verdict: 'go'; send: Action[]; repeat: string[]; cancel: string[] }
  | { verdict: 'human'; reason: 'write_in_progress' | 'needs_human' | 'policy' };

const text = (v: unknown) => String(v ?? '').trim().toLowerCase();

function sameResult(kind: WriteKind, a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  if (kind === 'reattempt') return a.date === b.date && a.slot === b.slot;
  if (kind === 'address') return text(a.line1) === text(b.line1) && text(a.landmark) === text(b.landmark) && a.pincode === b.pincode;
  return true; // prepaid, rto, opt_out: doing it twice gives the same result
}

function latest(writes: PastWrite[], kind: WriteKind): PastWrite | undefined {
  return writes.filter((w) => w.kind === kind).at(-1);
}

// What a person may do: everything, once no earlier write is open or unclear (section 8.8).
export const PERSON_POLICY: ChangePolicy = {
  second_reattempt: 'auto',
  rto_after_reattempt: 'auto',
  reattempt_after_rto: 'auto',
  second_address: 'auto',
};

const confirmedTime = (w: PastWrite) => (w.finished_at ?? w.created_at).getTime();

// The return or the booking the TMS holds now, from the confirmed writes. A re-attempt after an RTO
// undoes it in the TMS, and an RTO ends the booking.
export function activeNow(past: PastWrite[]): { confirmed: PastWrite[]; rto?: PastWrite; booking?: PastWrite } {
  const confirmed = past.filter((w) => w.status === 'confirmed' && w.kind !== 'opt_out').sort((a, b) => confirmedTime(a) - confirmedTime(b));
  const lastRto = latest(confirmed, 'rto');
  const lastBooking = latest(confirmed, 'reattempt');
  const rto = lastRto && !(lastBooking && confirmedTime(lastBooking) > confirmedTime(lastRto)) ? lastRto : undefined;
  return { confirmed, rto, booking: rto ? undefined : lastBooking };
}

export function decideAll(actions: Action[], past: PastWrite[], policy: ChangePolicy, at: Date): Decision {
  const writes = past.filter((w) => w.kind !== 'opt_out');
  if (writes.some((w) => w.status === 'sending' || w.status === 'unknown')) return { verdict: 'human', reason: 'write_in_progress' };
  if (writes.some((w) => w.status === 'needs_human')) return { verdict: 'human', reason: 'needs_human' };

  const { confirmed, rto: activeRto, booking: activeBooking } = activeNow(writes);

  const send: Action[] = [];
  const repeat: string[] = [];
  for (const action of actions) {
    const previous = action.kind === 'reattempt' ? activeBooking : action.kind === 'rto' ? activeRto : latest(confirmed, action.kind);
    if (previous && sameResult(action.kind, action.body, previous.body)) {
      repeat.push(previous.id);
      continue;
    }

    let rule: 'auto' | 'human' = 'auto';
    if (activeRto) {
      const p = policy.reattempt_after_rto;
      rule = p === 'recent' ? (at.getTime() - confirmedTime(activeRto) <= RTO_RECENT_MS ? 'auto' : 'human') : p;
    } else if (action.kind === 'reattempt' && activeBooking) rule = policy.second_reattempt;
    else if (action.kind === 'rto' && activeBooking) rule = policy.rto_after_reattempt;
    else if (action.kind === 'address' && previous) rule = policy.second_address;

    if (rule === 'human') return { verdict: 'human', reason: 'policy' };
    send.push(action);
  }

  // Writes that were never sent are replaced by the new answer.
  const cancel = send.length ? writes.filter((w) => w.status === 'queued' && w.attempts === 0).map((w) => w.id) : [];
  return { verdict: 'go', send, repeat, cancel };
}
