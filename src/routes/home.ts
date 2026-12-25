// What the home page shows besides its own text (section 10.2): the judges' sign-in, from DEMO_EMAIL and
// DEMO_PASSWORD. It is public on purpose: that account cannot see phone numbers or change settings.
import type { FastifyInstance } from 'fastify';

export type HomeDeps = { demoPage: boolean; demoEmail: string; demoPassword: string; adminEmail: string };

export function homeRoutes(app: FastifyInstance, d: HomeDeps): void {
  // Never the admin's account, also not after a mistake in the settings.
  const same = d.demoEmail.trim().toLowerCase() === d.adminEmail.trim().toLowerCase();
  const demo_sign_in = d.demoEmail && d.demoPassword && !same ? { email: d.demoEmail, password: d.demoPassword } : null;
  app.get('/api/home', async (_req, reply) => {
    reply.header('cache-control', 'no-store');
    return { demo_page: d.demoPage, demo_sign_in };
  });
}
