// The page headers of section 11.7, on every answer. A page may load scripts, styles, pictures and data
// only from our own server, and no other website may show it in a frame.
import type { FastifyInstance } from 'fastify';

function policy(styles: string): string {
  return [
    "default-src 'none'", "script-src 'self'", `style-src ${styles}`, "img-src 'self' data:", "font-src 'self'",
    "connect-src 'self'", "form-action 'self'", "base-uri 'none'", "frame-ancestors 'none'",
  ].join('; ');
}

const STRICT = policy("'self'");
// The console's shadcn/ui dialogs and menus add <style> elements. Scripts stay as strict as everywhere.
const CONSOLE = policy("'self' 'unsafe-inline'");
const CONSOLE_ROUTES = new Set(['/', '/ops', '/ops/*']);

export function pageHeaders(app: FastifyInstance): void {
  app.addHook('onRequest', async (req, reply) => {
    reply.headers({
      'content-security-policy': CONSOLE_ROUTES.has(req.routeOptions.url ?? '') ? CONSOLE : STRICT,
      'x-content-type-options': 'nosniff',
    });
  });
}
