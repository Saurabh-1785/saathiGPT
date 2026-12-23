// Section 5.6 and 8.8: what a newer "yes" may do, given the shipment's earlier writes.
import { describe, expect, it } from 'vitest';
import { decideAll, DEFAULT_POLICY, type PastWrite } from '../../src/write/policy.ts';

const AT = new Date('2026-12-23T05:00:00Z');
const minutesAgo = (m: number) => new Date(AT.getTime() - m * 60_000);
let n = 0;

function past(kind: PastWrite['kind'], body: Record<string, unknown>, status: string, finishedMinutesAgo = 10, attempts = 1): PastWrite {
  n++;
  return { id: `w${n}`, kind, body, status, attempts, finished_at: minutesAgo(finishedMinutesAgo), created_at: minutesAgo(finishedMinutesAgo + 1) };
}

const morning = { kind: 'reattempt' as const, body: { date: '2026-12-24', slot: 'morning', note: 'x' } };
const evening = { kind: 'reattempt' as const, body: { date: '2026-12-24', slot: 'evening', note: 'x' } };
const rto = { kind: 'rto' as const, body: { reason: 'Customer does not want it' } };
const address = { kind: 'address' as const, body: { line1: 'Flat 2, New Road', landmark: 'SBI ATM', city: 'Mumbai', pincode: '400002' } };
const prepaid = { kind: 'prepaid' as const, body: { mode: 'prepaid' } };

describe('nothing in the way', () => {
  it('sends a first write', () => {
    expect(decideAll([morning], [], DEFAULT_POLICY, AT)).toEqual({ verdict: 'go', send: [morning], repeat: [], cancel: [] });
  });

  it('ignores rejected and cancelled writes', () => {
    const history = [past('reattempt', morning.body, 'rejected'), past('reattempt', morning.body, 'cancelled', 5, 0)];
    expect(decideAll([morning], history, DEFAULT_POLICY, AT)).toMatchObject({ verdict: 'go', send: [morning] });
  });

  it('cancels an older write that was never sent, and sends the new one', () => {
    const old = past('reattempt', morning.body, 'queued', 1, 0);
    expect(decideAll([evening], [old], DEFAULT_POLICY, AT)).toEqual({ verdict: 'go', send: [evening], repeat: [], cancel: [old.id] });
  });
});

describe('a person decides', () => {
  it('while an earlier write is sending or unknown', () => {
    for (const status of ['sending', 'unknown']) {
      expect(decideAll([evening], [past('reattempt', morning.body, status)], DEFAULT_POLICY, AT)).toEqual({ verdict: 'human', reason: 'write_in_progress' });
    }
  });

  it('while a write is in needs_human, which the unique index does not cover', () => {
    expect(decideAll([address], [past('reattempt', morning.body, 'needs_human')], DEFAULT_POLICY, AT)).toEqual({ verdict: 'human', reason: 'needs_human' });
  });

  it('but an opt-out in flight does not block', () => {
    expect(decideAll([morning], [past('opt_out', {}, 'sending')], DEFAULT_POLICY, AT)).toMatchObject({ verdict: 'go' });
  });
});

describe('same result', () => {
  it('repeats the result when the latest confirmed write has the same body', () => {
    const w = past('reattempt', morning.body, 'confirmed');
    expect(decideAll([morning], [w], DEFAULT_POLICY, AT)).toEqual({ verdict: 'go', send: [], repeat: [w.id], cancel: [] });
  });

  it('compares only with the latest confirmed write: morning, evening, morning is three writes', () => {
    const history = [past('reattempt', morning.body, 'confirmed', 20), past('reattempt', evening.body, 'confirmed', 10)];
    expect(decideAll([morning], history, DEFAULT_POLICY, AT)).toMatchObject({ verdict: 'go', send: [morning] });
  });

  it('treats a second prepaid and a second RTO as the same result', () => {
    const p = past('prepaid', prepaid.body, 'confirmed');
    expect(decideAll([prepaid], [p], DEFAULT_POLICY, AT)).toMatchObject({ send: [], repeat: [p.id] });
    const r = past('rto', { reason: 'other text' }, 'confirmed');
    expect(decideAll([rto], [r], DEFAULT_POLICY, AT)).toMatchObject({ send: [], repeat: [r.id] });
  });
});

describe('tms_change_policy', () => {
  it('second re-attempt and second address are automatic, or a person when set to human', () => {
    const booked = [past('reattempt', morning.body, 'confirmed')];
    expect(decideAll([evening], booked, DEFAULT_POLICY, AT)).toMatchObject({ verdict: 'go', send: [evening] });
    expect(decideAll([evening], booked, { ...DEFAULT_POLICY, second_reattempt: 'human' }, AT)).toEqual({ verdict: 'human', reason: 'policy' });

    const moved = [past('address', { ...address.body, line1: 'Old House 1' }, 'confirmed')];
    expect(decideAll([address], moved, DEFAULT_POLICY, AT)).toMatchObject({ verdict: 'go', send: [address] });
    expect(decideAll([address], moved, { ...DEFAULT_POLICY, second_address: 'human' }, AT)).toEqual({ verdict: 'human', reason: 'policy' });
  });

  it('an address after a booking is a different kind and goes ahead', () => {
    expect(decideAll([address], [past('reattempt', morning.body, 'confirmed')], { ...DEFAULT_POLICY, second_reattempt: 'human' }, AT))
      .toMatchObject({ verdict: 'go', send: [address] });
  });

  it('RTO after a booking follows rto_after_reattempt', () => {
    const booked = [past('reattempt', morning.body, 'confirmed')];
    expect(decideAll([rto], booked, DEFAULT_POLICY, AT)).toMatchObject({ verdict: 'go', send: [rto] });
    expect(decideAll([rto], booked, { ...DEFAULT_POLICY, rto_after_reattempt: 'human' }, AT)).toEqual({ verdict: 'human', reason: 'policy' });
  });

  it('after an RTO, every kind of write is automatic for 30 minutes, then a person', () => {
    const recent = [past('rto', rto.body, 'confirmed', 5)];
    const old = [past('rto', rto.body, 'confirmed', 40)];
    for (const action of [morning, address, prepaid]) {
      expect(decideAll([action], recent, DEFAULT_POLICY, AT)).toMatchObject({ verdict: 'go', send: [action] });
      expect(decideAll([action], old, DEFAULT_POLICY, AT)).toEqual({ verdict: 'human', reason: 'policy' });
    }
  });

  it('a re-attempt after the RTO undoes it, so a new RTO is not a repeat', () => {
    const history = [past('rto', rto.body, 'confirmed', 20), past('reattempt', morning.body, 'confirmed', 10)];
    expect(decideAll([rto], history, DEFAULT_POLICY, AT)).toMatchObject({ verdict: 'go', send: [rto] });
  });

  it('the same booking again after an RTO is a new write, not a repeat', () => {
    const history = [past('reattempt', morning.body, 'confirmed', 20), past('rto', rto.body, 'confirmed', 10)];
    expect(decideAll([morning], history, DEFAULT_POLICY, AT)).toMatchObject({ verdict: 'go', send: [morning] });
  });

  it('one action needing a person sends the whole "yes" to a person', () => {
    const old = [past('rto', rto.body, 'confirmed', 40)];
    expect(decideAll([address, morning], old, DEFAULT_POLICY, AT)).toEqual({ verdict: 'human', reason: 'policy' });
  });
});
