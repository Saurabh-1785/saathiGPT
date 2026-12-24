// Sections 9.6 and 11.7: password hashes and the signed login cookie.
import { afterEach, describe, expect, it } from 'vitest';
import { fixClock, useRealClock } from '../../src/clock.ts';
import { hashPassword, verifyPassword } from '../../src/crypto.ts';
import { createSessions, SESSION_MS } from '../../src/session.ts';

afterEach(() => useRealClock());

describe('passwords', () => {
  it('scrypt with a random salt: the same password gives two hashes, and both match only that password', async () => {
    const [a, b] = await Promise.all([hashPassword('correct horse battery'), hashPassword('correct horse battery')]);
    expect(a).toMatch(/^scrypt\$/);
    expect(a).not.toBe(b);
    expect(a).not.toContain('correct');
    expect(await verifyPassword('correct horse battery', a)).toBe(true);
    expect(await verifyPassword('correct horse battery', b)).toBe(true);
    expect(await verifyPassword('correct horse batterz', a)).toBe(false);
  });

  it('refuses fewer than 12 characters, and a broken hash matches nothing', async () => {
    await expect(hashPassword('short')).rejects.toThrow(/12/);
    expect(await verifyPassword('x', 'x')).toBe(false);
    expect(await verifyPassword('', 'scrypt$1$1$1$$')).toBe(false);
  });
});

describe('the session cookie', () => {
  const sessions = createSessions(Buffer.alloc(32, 7).toString('base64'));
  const user = { id: '5b0c9a52-7f0f-4c0e-9a51-0f6f5d1c2e11', role: 'agent' as const };

  it('gives back the user id and role for 12 hours', () => {
    fixClock('2026-12-24T10:00:00+05:30');
    const value = sessions.sign(user);
    expect(sessions.read(value)).toEqual(user);
    fixClock('2026-12-24T21:59:59+05:30');
    expect(sessions.read(value)).toEqual(user);
    fixClock('2026-12-24T22:00:01+05:30');
    expect(sessions.read(value)).toBeNull();
    expect(SESSION_MS).toBe(12 * 60 * 60_000);
  });

  it('refuses a changed payload, a changed signature, another secret and rubbish', () => {
    const value = sessions.sign(user);
    const [payload, mac] = value.split('.') as [string, string];
    const admin = Buffer.from(Buffer.from(payload, 'base64url').toString().replace('agent', 'admin')).toString('base64url');
    expect(sessions.read(`${admin}.${mac}`)).toBeNull();
    // The first character, so the signature always really changes.
    expect(sessions.read(`${payload}.${mac[0] === 'A' ? 'B' : 'A'}${mac.slice(1)}`)).toBeNull();
    expect(createSessions(Buffer.alloc(32, 8).toString('base64')).read(value)).toBeNull();
    for (const bad of [undefined, '', '.', 'a.b', payload]) expect(sessions.read(bad)).toBeNull();
  });
});
