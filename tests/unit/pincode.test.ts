// Section 8.5: the checks in order, the city map row by row, and the second-try hand-offs.
import { describe, expect, it } from 'vitest';
import { checkPincode, missingAddressParts, pinFailureAction } from '../../src/rules/pincode.ts';

describe('check 1: exactly 6 digits, first digit not 0', () => {
  it.each(['40002', '4000211', '040001', '', 'abcdef', '40 0021'])('refuses %j with pin.wrong_length', (pin) => {
    expect(checkPincode(pin, 'Mumbai', true)).toBe('pin.wrong_length');
  });

  it('comes before the city check', () => {
    expect(checkPincode('56003', 'Mumbai', true)).toBe('pin.wrong_length');
  });
});

describe('check 2: the first 3 digits belong to the NDR city', () => {
  it.each([
    ['Mumbai', '400021', null],
    ['Delhi', '110014', null],
    ['Bengaluru', '560034', '562123'],
    ['Jaipur', '302018', '303007'],
    ['Pune', '411001', '412105'],
    ['Coimbatore', '641001', '642001'],
    ['Lucknow', '226001', '227105'],
    ['Hyderabad', '500001', '501401'],
    ['Chennai', '600001', '603103'],
    ['Patna', '800001', '801503'],
  ])('%s accepts its pack prefix and its outskirts', (city, pin, outskirts) => {
    expect(checkPincode(pin, city as string, true)).toBe('ok');
    if (outskirts) expect(checkPincode(outskirts, city as string, true)).toBe('ok');
  });

  it('Mumbai and Delhi have no outskirts prefix', () => {
    expect(checkPincode('401101', 'Mumbai', true)).toBe('pin.other_city');
    expect(checkPincode('121001', 'Delhi', true)).toBe('pin.other_city');
  });

  it('refuses a pincode of another city with pin.other_city', () => {
    expect(checkPincode('560034', 'Mumbai', true)).toBe('pin.other_city');
  });

  it('matches the city name in any case and with Bangalore for Bengaluru', () => {
    expect(checkPincode('560034', 'bengaluru', true)).toBe('ok');
    expect(checkPincode('560034', 'Bangalore', true)).toBe('ok');
  });

  it('is skipped for any other city', () => {
    expect(checkPincode('700001', 'Kolkata', true)).toBe('ok');
  });

  it('comes before the served check', () => {
    expect(checkPincode('560034', 'Mumbai', false)).toBe('pin.other_city');
  });
});

describe('check 3: GET /v1/pincodes says it is served', () => {
  it('refuses an unserved pincode with pin.not_served', () => {
    expect(checkPincode('400021', 'Mumbai', false)).toBe('pin.not_served');
  });

  it('lets the "yes" go ahead when the TMS could not answer; the write checks again', () => {
    expect(checkPincode('400021', 'Mumbai', 'unknown')).toBe('unchecked');
  });
});

describe('second failed try', () => {
  it('pin.other_city twice hands off with pincode_city', () => {
    expect(pinFailureAction('pin.other_city', 0)).toEqual({ action: 'retry' });
    expect(pinFailureAction('pin.other_city', 1)).toEqual({ action: 'handoff', reason: 'pincode_city' });
  });

  it('pin.not_served twice hands off with pincode_unserviceable', () => {
    expect(pinFailureAction('pin.not_served', 0)).toEqual({ action: 'retry' });
    expect(pinFailureAction('pin.not_served', 1)).toEqual({ action: 'handoff', reason: 'pincode_unserviceable' });
  });

  it('a wrong length is asked again, never handed off', () => {
    expect(pinFailureAction('pin.wrong_length', 3)).toEqual({ action: 'retry' });
  });
});

describe('check 4: line1, landmark and pincode are all present', () => {
  it('lists what is missing, for ask.missing_address_parts', () => {
    expect(missingAddressParts({ line1: 'Flat 2', landmark: 'SBI ATM', pincode: '400021' })).toEqual([]);
    expect(missingAddressParts({ line1: 'Flat 2' })).toEqual(['landmark', 'pincode']);
    expect(missingAddressParts({})).toEqual(['line1', 'landmark', 'pincode']);
  });

  it('counts an empty landmark ("none", "nahi hai") as given', () => {
    expect(missingAddressParts({ line1: 'Flat 2', landmark: '', pincode: '400021' })).toEqual([]);
  });
});
