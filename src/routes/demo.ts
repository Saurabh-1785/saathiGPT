// The demo page's one endpoint (section 9.5). No login: it makes a test NDR in our own sandbox
// tenant and starts its chat. POST /v1/sandbox/ndr ignores the Idempotency-Key, so it is called
// once and never retried (docs/tms-findings.md, check 11); a failure is a 502.
import rateLimit from '@fastify/rate-limit';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { istDate, now } from '../clock.ts';
import type { Db } from '../db/client.ts';
import * as q from '../db/queries.ts';
import type { Sync } from '../sync/poll.ts';
import { type TmsClient, TmsError, type TmsTenant } from '../tms/client.ts';
import { ApiError } from './errors.ts';

export type DemoDeps = {
  enabled: boolean;
  db: Db;
  tms: TmsClient;
  ownTenant: () => TmsTenant;
  sync: Pick<Sync, 'startDemo'>;
  deadlineMs: number;
  // The database answers and the sync knows our own tenant.
  ready: () => Promise<void>;
};

const PER_HOUR_PER_IP = 20;
const PER_DAY = 150;

const DemoBody = z.object({
  reason_code: z.enum(['CUSTOMER_NOT_REACHABLE', 'ADDRESS_ISSUE', 'FUTURE_DELIVERY_REQUESTED', 'CUSTOMER_REFUSED', 'COD_NOT_READY']),
  language: z.enum(['en', 'hi', 'ta']).nullish(),
  customer_name: z.string().trim().min(1).max(60).regex(/^[\p{L}\p{M} .'-]+$/u),
});

export async function demoRoutes(app: FastifyInstance, d: DemoDeps): Promise<void> {
  await app.register(rateLimit, {
    global: false,
    errorResponseBuilder: (_req, ctx) => new ApiError(429, 'too_many_requests', `Too many test NDRs. Try again in ${ctx.after}.`),
  });
  const today = { day: '', count: 0 };

  function takeOneOfToday(): boolean {
    const day = istDate();
    if (today.day !== day) Object.assign(today, { day, count: 0 });
    if (today.count >= PER_DAY) return false;
    today.count++;
    return true;
  }

  app.post('/api/demo/conversations', { config: { rateLimit: { max: PER_HOUR_PER_IP, timeWindow: 60 * 60_000 } } }, async (req, reply) => {
    if (!d.enabled) throw new ApiError(404, 'not_found', 'Not found.');
    const body = DemoBody.safeParse(req.body);
    if (!body.success) {
      throw new ApiError(400, 'invalid_request', 'reason_code must be one of the five reasons, language en, hi or ta, and customer_name 1 to 60 letters.');
    }
    if (!takeOneOfToday()) throw new ApiError(429, 'too_many_requests', 'The demo made 150 test NDRs today. Try again tomorrow.');
    await d.ready();

    const { reason_code, language, customer_name } = body.data;
    let ndr;
    try {
      ndr = await d.tms.createSandboxNdr(
        d.ownTenant(),
        { reason_code, language: language ?? null, customer_name },
        { priority: 3, deadlineAt: now().getTime() + d.deadlineMs },
      );
    } catch (e) {
      if (e instanceof TmsError) throw new ApiError(502, 'tms_unavailable', 'The TMS did not create the test NDR. Try again in a minute.');
      throw e;
    }

    const conversationId = await d.sync.startDemo(ndr);
    const token = await q.chatToken(d.db, conversationId);
    reply.status(201);
    return { awb: ndr.awb, chat_url: `/c/${token}`, console_url: `/ops/conversations/${conversationId}` };
  });
}
