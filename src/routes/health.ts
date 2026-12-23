// GET /health: no login and never a database call (rule 9), so it cannot wake Neon.
import type { FastifyInstance } from 'fastify';
import pkg from '../../package.json' with { type: 'json' };

export function healthRoutes(app: FastifyInstance): void {
  app.get('/health', async () => ({
    ok: true,
    version: pkg.version,
    uptime_s: Math.floor(process.uptime()),
  }));
}
