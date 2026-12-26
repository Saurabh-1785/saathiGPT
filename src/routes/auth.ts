// Console sign-in (section 9.6). The cookie is HttpOnly, so no script on the page can read it.
import rateLimit from '@fastify/rate-limit';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { hashPassword, verifyPassword } from '../crypto.ts';
import type { Db } from '../db/client.ts';
import * as q from '../db/queries.ts';
import { SESSION_MS, type Sessions } from '../session.ts';
import { ApiError, parsed } from './errors.ts';

export type AuthDeps = { db: Db; sessions: Sessions; ready: () => Promise<void> };

export const COOKIE = 'ops_session';
const COOKIE_OPTIONS = { httpOnly: true, secure: true, sameSite: 'lax', path: '/' } as const;
const TRIES = 10;
const TRIES_WINDOW_MS = 15 * 60_000;

const LoginBody = z.object({
  email: z.string().trim().toLowerCase().min(1, 'Write your email address.').max(200, 'An email address has at most 200 characters.'),
  password: z.string().min(1, 'Write your password.').max(200, 'A password has at most 200 characters.'),
});

export const notSignedIn = () => new ApiError(401, 'not_signed_in', 'Sign in first.');

export async function authRoutes(app: FastifyInstance, d: AuthDeps): Promise<void> {
  await app.register(rateLimit, {
    global: false,
    errorResponseBuilder: () => new ApiError(429, 'too_many_requests', 'Too many tries, wait 15 minutes.'),
  });
  // An unknown email is checked against this, so it takes as long as a wrong password.
  let nobody: Promise<string> | null = null;

  app.post('/api/auth/login', { config: { rateLimit: { max: TRIES, timeWindow: TRIES_WINDOW_MS } } }, async (req, reply) => {
    const { email, password } = parsed(LoginBody, req.body);
    await d.ready();
    const user = await q.opsUserByEmail(d.db, email);
    nobody ??= hashPassword('no user has this password');
    const right = await verifyPassword(password, user?.password_hash ?? (await nobody));
    if (!user || !right) throw new ApiError(401, 'not_signed_in', 'Email or password is wrong.');
    reply.setCookie(COOKIE, d.sessions.sign(user), { ...COOKIE_OPTIONS, maxAge: SESSION_MS / 1000 });
    return { name: user.name, role: user.role };
  });

  app.post('/api/auth/logout', async (_req, reply) => {
    reply.clearCookie(COOKIE, COOKIE_OPTIONS);
    return reply.status(204).send();
  });

  app.get('/api/auth/me', async (req) => {
    const session = d.sessions.read(req.cookies[COOKIE]);
    if (!session) throw notSignedIn();
    await d.ready();
    const user = await q.opsUserById(d.db, session.id);
    if (!user) throw notSignedIn();
    return { name: user.name, role: user.role };
  });
}
