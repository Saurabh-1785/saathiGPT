// The console's login cookie (sections 9.6 and 11.7): the user id, the role and the expiry, signed with
// SESSION_SECRET. Checking it needs no database call. It is signed, not encrypted: nothing in it is secret.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { now } from './clock.ts';

export type OpsUser = { id: string; role: 'admin' | 'agent' };
export const SESSION_MS = 12 * 60 * 60_000;

export function createSessions(secretBase64: string) {
  const secret = Buffer.from(secretBase64, 'base64');
  const macOf = (payload: string) => createHmac('sha256', secret).update(payload).digest();

  return {
    sign(user: OpsUser): string {
      const payload = Buffer.from(JSON.stringify({ id: user.id, role: user.role, exp: now().getTime() + SESSION_MS })).toString('base64url');
      return `${payload}.${macOf(payload).toString('base64url')}`;
    },
    // Null when the cookie is missing, changed or too old.
    read(value: string | undefined): OpsUser | null {
      const [payload, mac] = (value ?? '').split('.');
      if (!payload || !mac) return null;
      const given = Buffer.from(mac, 'base64url');
      const right = macOf(payload);
      if (given.length !== right.length || !timingSafeEqual(given, right)) return null;
      const { id, role, exp } = JSON.parse(Buffer.from(payload, 'base64url').toString()) as OpsUser & { exp: number };
      return exp > now().getTime() ? { id, role } : null;
    },
  };
}

export type Sessions = ReturnType<typeof createSessions>;
