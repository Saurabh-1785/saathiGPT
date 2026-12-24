// Section 5.2: every listed transition is allowed; anything else throws.
import { describe, expect, it } from 'vitest';
import { assertMove, canMove, STATES, type State } from '../../src/chat/states.ts';

const rows: [number, (State | 'none')[], State[]][] = [
  [1, ['none'], ['opening_sent']],
  [2, ['none'], ['opted_out']],
  [3, ['none'], ['resolved']],
  [4, ['opening_sent'], ['reminded']],
  [5, ['reminded'], ['needs_human']],
  [6, ['opening_sent', 'reminded'], ['collecting']],
  [7, ['opening_sent', 'reminded'], ['confirming']],
  [8, ['collecting'], ['collecting']],
  [9, ['collecting'], ['confirming']],
  [10, ['collecting'], ['needs_human']],
  [12, ['collecting', 'confirming'], ['collecting', 'confirming']],
  [13, ['collecting', 'confirming'], ['needs_human']],
  [14, ['confirming'], ['writing']],
  [15, ['confirming'], ['collecting']],
  [16, ['confirming'], ['confirming']],
  [18, ['writing'], ['resolved']],
  [19, ['writing'], ['offering_slot']],
  [20, ['writing'], ['write_pending']],
  [21, ['writing'], ['collecting']],
  [22, ['writing', 'write_pending'], ['needs_human']],
  [23, ['write_pending'], ['resolved', 'offering_slot']],
  [25, ['offering_slot'], ['confirming', 'collecting']],
  [26, ['offering_slot'], ['resolved']],
  [27, ['resolved'], ['resolved']],
  [28, ['resolved'], ['confirming', 'collecting']],
  [29, ['resolved'], ['needs_human']],
  [30, ['needs_human'], ['collecting', 'confirming']],
  [31, ['needs_human'], ['needs_human']],
  [32, ['needs_human'], ['writing']],
  [34, ['needs_human'], ['closed']],
  [36, ['closed'], ['collecting', 'confirming']],
  [37, ['closed'], ['closed']],
];

describe('5.2 transitions', () => {
  it.each(rows)('row %i is allowed', (_row, from, to) => {
    for (const f of from) for (const t of to) expect(canMove(f, t)).toBe(true);
  });

  it('row 35: abuse closes any state except opted_out, writing and write_pending', () => {
    for (const s of STATES) expect(canMove(s, 'closed')).toBe(!['opted_out', 'writing', 'write_pending'].includes(s));
  });

  it('rows 22, 24 and 38: any state except opted_out can go to a person', () => {
    for (const s of STATES) expect(canMove(s, 'needs_human')).toBe(s !== 'opted_out');
  });

  it('row 39: STOP from any state, and opted_out is final', () => {
    for (const s of STATES) if (s !== 'opted_out') expect(canMove(s, 'opted_out')).toBe(true);
    for (const s of STATES) if (s !== 'opted_out') expect(canMove('opted_out', s)).toBe(false);
  });

  it('row 32: an ops user submits an action in any state they can hold', () => {
    for (const s of STATES) expect(canMove(s, 'writing', 'ops_action')).toBe(!['opted_out', 'writing', 'write_pending'].includes(s));
  });

  it('row 33: hand-back goes to collecting, write_pending or resolved from any state but opted_out', () => {
    for (const s of STATES) for (const to of ['collecting', 'write_pending', 'resolved'] as const) expect(canMove(s, to, 'hand_back')).toBe(s !== 'opted_out');
    expect(canMove('collecting', 'writing', 'hand_back')).toBe(false);
  });

  it.each([
    ['opening_sent', 'writing'],
    ['collecting', 'writing'],
    ['resolved', 'writing'],
    ['write_pending', 'confirming'],
    ['writing', 'closed'],
    ['writing', 'confirming'],
    ['offering_slot', 'writing'],
    ['none', 'collecting'],
  ] as const)('refuses %s to %s', (from, to) => {
    expect(canMove(from, to)).toBe(false);
    expect(() => assertMove(from, to)).toThrow(/not allowed/);
  });
});
