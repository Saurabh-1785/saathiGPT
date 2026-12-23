import { describe, expect, it } from 'vitest';
import { createPhoneHasher, normalPhone } from '../../src/crypto.ts';

const KEY = Buffer.alloc(32, 3).toString('base64');
const SHARED = '9000000001';
const hash = createPhoneHasher(KEY, [SHARED]);

describe('normalPhone', () => {
  it('keeps the last 10 digits of common Indian forms', () => {
    for (const p of ['9876543210', '+91 98765 43210', '91-9876543210', '09876543210']) expect(normalPhone(p)).toBe('9876543210');
  });

  it('gives null for anything else', () => {
    for (const p of ['', '12345', '98765432101234', 'call me']) expect(normalPhone(p)).toBeNull();
  });
});

describe('phone hash', () => {
  it('is the same for one phone on every AWB, so STOP covers the person', () => {
    expect(hash('9876543210', 'AWB1')).toBe(hash('+91 98765 43210', 'AWB2'));
  });

  it('is different for different phones', () => {
    expect(hash('9876543210', 'AWB1')).not.toBe(hash('9876543211', 'AWB1'));
  });

  it('makes a shared test phone a different customer on each AWB', () => {
    expect(hash(SHARED, 'AWB1')).not.toBe(hash(SHARED, 'AWB2'));
    expect(hash(SHARED, 'AWB1')).toBe(hash(`+91 ${SHARED}`, 'AWB1'));
  });

  it('depends on the secret key', () => {
    const other = createPhoneHasher(Buffer.alloc(32, 4).toString('base64'), [SHARED]);
    expect(other('9876543210', 'AWB1')).not.toBe(hash('9876543210', 'AWB1'));
  });

  it('is 64 hex characters and holds no digits of the phone in a row', () => {
    const h = hash('9876543210', 'AWB1')!;
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(h).not.toContain('98765');
  });

  it('gives null for a phone that is not a phone', () => {
    expect(hash('12345', 'AWB1')).toBeNull();
  });
});
