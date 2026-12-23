import { describe, expect, it } from 'vitest';
import { compareWithTms } from '../../src/tms/readback.ts';

// Shapes copied from the sandbox (docs/tms-findings.md).
const base = {
  awb: 'DLVC28D100000',
  status: 'NDR',
  payment_mode: 'COD',
  address: { line1: 'Flat 302, Shanti Apartments', landmark: null, city: 'Mumbai', pincode: '400021' },
  next_attempt: null,
  opted_out: false,
  timeline: [{ at: '2026-12-19T22:50:42.847Z', event: 'DELIVERY_FAILED', detail: 'CUSTOMER_NOT_REACHABLE' }],
};
const booked = { ...base, status: 'REATTEMPT_SCHEDULED', next_attempt: { date: '2026-12-24', slot: 'evening' } };
const reattempt = { date: '2026-12-24', slot: 'evening', note: 'x' };

describe('compareWithTms', () => {
  it('reattempt: same date and slot, and still scheduled', () => {
    expect(compareWithTms('reattempt', reattempt, booked)).toBe('match');
    expect(compareWithTms('reattempt', { ...reattempt, slot: 'morning' }, booked)).toBe('no_match');
    expect(compareWithTms('reattempt', reattempt, base)).toBe('no_match');
  });

  it('reattempt: an RTO keeps next_attempt, so status decides', () => {
    expect(compareWithTms('reattempt', reattempt, { ...booked, status: 'RTO_CONFIRMED' })).toBe('no_match');
  });

  it('address: same pincode, and line1 equal after removing case, spaces and punctuation', () => {
    expect(compareWithTms('address', { line1: 'flat 302 shanti apartments', pincode: '400021' }, base)).toBe('match');
    expect(compareWithTms('address', { line1: 'Flat 302, Shanti Apartments', pincode: '400022' }, base)).toBe('no_match');
    expect(compareWithTms('address', { line1: 'Flat 303, Shanti Apartments', pincode: '400021' }, base)).toBe('no_match');
  });

  it('prepaid: the TMS says PREPAID_PENDING', () => {
    expect(compareWithTms('prepaid', { mode: 'prepaid' }, { ...base, payment_mode: 'PREPAID_PENDING' })).toBe('match');
    expect(compareWithTms('prepaid', { mode: 'prepaid' }, base)).toBe('no_match');
    expect(compareWithTms('prepaid', { mode: 'prepaid' }, { ...base, payment_mode: 'SOMETHING_NEW' })).toBe('cannot_tell');
  });

  it('rto and opt_out', () => {
    expect(compareWithTms('rto', { reason: 'x' }, { ...booked, status: 'RTO_CONFIRMED' })).toBe('match');
    expect(compareWithTms('rto', { reason: 'x' }, booked)).toBe('no_match');
    expect(compareWithTms('opt_out', {}, { ...base, opted_out: true })).toBe('match');
    expect(compareWithTms('opt_out', {}, base)).toBe('no_match');
  });

  it('cannot tell from an unexpected shape', () => {
    expect(compareWithTms('reattempt', reattempt, { awb: 'X' })).toBe('cannot_tell');
    expect(compareWithTms('rto', {}, null)).toBe('cannot_tell');
    expect(compareWithTms('address', { line1: 'x' }, base)).toBe('cannot_tell');
  });
});
