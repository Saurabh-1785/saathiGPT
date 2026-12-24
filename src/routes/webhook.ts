// POST /api/webhooks/tms/{secret} (section 9.3). Answers at once; the work happens after.
// The body is only a hint (src/sync/webhook.ts): the NDR itself is always fetched from the TMS.
// GET .../recent shows the shape of the last 20 calls, names only and never a value, for sandbox
// check 12; the Northflank logs are not open to us. It also says how the visitor's address of this very
// request was chosen (scripts/check-client-ip.ts), never the address.
import { createHash, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { now } from '../clock.ts';
import { log } from '../log.ts';
import { awbLikeFields, awbPathInHint, fieldNames } from '../sync/webhook.ts';
import { forwardedCheck } from './client-ip.ts';
import { ApiError } from './errors.ts';

export type WebhookDeps = {
  // TMS_WEBHOOK_SECRET
  secret: string;
  // Starts the work in the background and returns at once.
  onHint: (body: unknown) => void;
};

const digest = (s: string) => createHash('sha256').update(s).digest();
const KEEP = 20;

type Seen = { at: string; fields: string[]; headers: string[]; awb_at: string | null; awb_like: string[] };

export function webhookRoutes(app: FastifyInstance, d: WebhookDeps): void {
  const expected = digest(d.secret);
  const recent: Seen[] = [];
  const check = (params: unknown) => {
    const { secret } = params as { secret: string };
    if (!timingSafeEqual(digest(secret), expected)) throw new ApiError(404, 'not_found', 'Not found.');
  };

  app.get('/api/webhooks/tms/:secret/recent', async (req) => {
    check(req.params);
    const forwarded = forwardedCheck(req);
    log.info('forwarded_check', { count: forwarded.entries, forged_used: forwarded.forged_used });
    return { calls: recent, forwarded };
  });

  app.post('/api/webhooks/tms/:secret', async (req) => {
    check(req.params);
    const fields = fieldNames(req.body);
    log.info('webhook_received', { fields });
    recent.unshift({ at: now().toISOString(), fields, headers: Object.keys(req.headers).sort(), awb_at: awbPathInHint(req.body), awb_like: awbLikeFields(req.body) });
    recent.length = Math.min(recent.length, KEEP);
    d.onHint(req.body);
    return { ok: true };
  });
}
