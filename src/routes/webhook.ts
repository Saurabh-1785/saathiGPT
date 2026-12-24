// POST /api/webhooks/tms/{secret} (section 9.3). Answers at once; the work happens after.
// The body is only a hint (src/sync/webhook.ts): the NDR itself is always fetched from the TMS.
import { createHash, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { log } from '../log.ts';
import { fieldNames } from '../sync/webhook.ts';
import { ApiError } from './errors.ts';

export type WebhookDeps = {
  // TMS_WEBHOOK_SECRET
  secret: string;
  // Starts the work in the background and returns at once.
  onHint: (body: unknown) => void;
};

const digest = (s: string) => createHash('sha256').update(s).digest();

export function webhookRoutes(app: FastifyInstance, d: WebhookDeps): void {
  const expected = digest(d.secret);
  app.post('/api/webhooks/tms/:secret', async (req) => {
    const { secret } = req.params as { secret: string };
    if (!timingSafeEqual(digest(secret), expected)) throw new ApiError(404, 'not_found', 'Not found.');
    log.info('webhook_received', { fields: fieldNames(req.body) });
    d.onHint(req.body);
    return { ok: true };
  });
}
