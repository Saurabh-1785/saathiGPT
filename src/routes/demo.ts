// The demo page's one endpoint (section 9.5). No login: src/sync/demo.ts makes a test NDR in our own
// sandbox tenant, or takes a saved one when the TMS cannot, and starts its chat.
import rateLimit from '@fastify/rate-limit';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { istDate } from '../clock.ts';
import type { Db } from '../db/client.ts';
import * as q from '../db/queries.ts';
import type { DemoStarter } from '../sync/demo.ts';
import { type ErrorKind, TmsError } from '../tms/client.ts';
import { ApiError } from './errors.ts';

export type DemoDeps = {
  enabled: boolean;
  db: Db;
  starter: Pick<DemoStarter, 'start'>;
  // The database answers and the sync knows our own tenant.
  ready: () => Promise<void>;
};

const PER_HOUR_PER_IP = 20;
const PER_DAY = 150;

const BACKUP_NOTICE = 'The TMS cannot create a new parcel right now, so this chat uses an existing test parcel. All customers are simulated.';

const BUSY = ['tms_busy', 'Many people are using the demo, and the TMS allows only a few calls a minute. Try again in a minute.'] as const;
const REFUSED = ['tms_refused', 'The TMS refused this test parcel. Choose another reason or language.'] as const;
const DOWN = ['tms_unavailable', 'The TMS cannot create a test parcel right now, and no spare one is free. Try again in a few minutes.'] as const;
const FAILED: Partial<Record<ErrorKind, readonly [string, string]>> = {
  deadline: BUSY,
  rejected: REFUSED,
  key_rejected: ['tms_key_rejected', 'The TMS does not accept our key, so the demo cannot start. Trying again will not help; our team has to fix it.'],
};

function failed(e: TmsError): ApiError {
  const [code, message] = e.status === 429 ? BUSY : (FAILED[e.kind] ?? DOWN);
  return new ApiError(502, code, message);
}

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
    const { conversationId, awb, backupCity } = await d.starter
      .start({ reason_code, language: language ?? null, customer_name })
      .catch((e: unknown) => {
        throw e instanceof TmsError ? failed(e) : e;
      });
    const token = await q.chatToken(d.db, conversationId);
    reply.status(201);
    return {
      awb, chat_url: `/c/${token}`, console_url: `/ops/conversations/${conversationId}`,
      ...(backupCity === undefined ? {} : { notice: BACKUP_NOTICE, city: backupCity }),
    };
  });
}
