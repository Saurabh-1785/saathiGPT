// The two test hooks (sections 3.7 and 9.2). They answer exactly the fields of the problem statement.
// No login: a working TMS key is needed, there is a limit of 300 requests a minute per IP and the
// body limit: 4 KB to start a chat, 16 KB for a message. The engine handles each message exactly as it
// does for the web chat.
import rateLimit from '@fastify/rate-limit';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Engine } from '../chat/engine.ts';
import { now } from '../clock.ts';
import type { Db } from '../db/client.ts';
import * as q from '../db/queries.ts';
import type { Ingested } from '../sync/ingest.ts';
import { type TmsClient, TmsError } from '../tms/client.ts';
import type { Ndr } from '../tms/schemas.ts';
import type { Tenants } from '../tms/tenants.ts';
import { ApiError } from './errors.ts';

export type HookDeps = {
  enabled: boolean;
  deadlineMs: number;
  db: Db;
  tms: TmsClient;
  tenants: Tenants;
  engine: Engine;
  ingest: (tenantId: string, ndr: Ndr) => Promise<Ingested>;
  // Resolves once the database answers and the migrations ran (section 16.9, rule 5).
  ready: () => Promise<void>;
};

const PER_MINUTE = 300;
// 2,000 Hindi or Tamil letters are 6 KB, or 12 KB when the caller writes each one as \uXXXX.
const MESSAGE_BODY_LIMIT = 16 * 1024;
// The last of the time is kept for saving the turn, so the answer itself leaves before the limit.
const SAVING_MS = 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// The database cannot store a NUL, and half of a character pair cannot be written in a URL or in JSON.
const Text = z.string().trim().min(1).refine((s) => s.isWellFormed() && !s.includes('\0'));
// Only what an HTTP header can carry: no line break and nothing outside Latin-1.
const Key = Text.regex(/^[\t\x20-\x7e\x80-\xff]+$/);
const StartBody = z.object({ awb: Text, tms_api_key: Key });
const MessageBody = z.object({ text: Text.max(2000) });

const notFound = () => new ApiError(404, 'not_found', 'Not found.');
const messages = (texts: string[]) => texts.map((text) => ({ text }));

export async function evalRoutes(app: FastifyInstance, d: HookDeps): Promise<void> {
  await app.register(rateLimit, {
    global: false,
    errorResponseBuilder: (_req, ctx) => new ApiError(429, 'too_many_requests', `Too many requests. Try again in ${ctx.after}.`),
  });
  const limit = { rateLimit: { max: PER_MINUTE, timeWindow: 60_000 } };
  // Counted from the arrival, so waiting for the database counts too.
  const deadline = () => now().getTime() + d.deadlineMs - SAVING_MS;

  app.post('/api/eval/conversations', { config: limit }, async (req) => {
    if (!d.enabled) throw notFound();
    const body = StartBody.safeParse(req.body);
    if (!body.success) throw new ApiError(400, 'invalid_request', 'awb and tms_api_key must be non-empty text, with no line break or broken character.');
    const { awb, tms_api_key: apiKey } = body.data;
    const deadlineAt = deadline();
    await d.ready();

    let ndr: Ndr | null;
    try {
      ndr = await d.tms.findNdr(d.tenants.forKey(apiKey), awb, { priority: 2, deadlineAt });
    } catch (e) {
      throw lookupProblem(e, () => d.tenants.forget(apiKey));
    }
    if (!ndr) throw new ApiError(404, 'ndr_not_found', 'No NDR found for this AWB.');

    const tenantId = await d.tenants.idFor(apiKey, 'eval');
    const ids = await d.ingest(tenantId, ndr);
    const started = await d.engine.startForHook({ tenantId, shipmentId: ids.shipmentId, ndrId: ids.ndrId, ndrClosed: ndr.status === 'closed' });
    return { conversation_id: started.conversationId, messages: messages(started.messages) };
  });

  app.post('/api/eval/conversations/:id/messages', { config: limit, bodyLimit: MESSAGE_BODY_LIMIT }, async (req) => {
    if (!d.enabled) throw notFound();
    const { id } = req.params as { id: string };
    if (!UUID.test(id)) throw notFound();
    const body = MessageBody.safeParse(req.body);
    if (!body.success) throw new ApiError(400, 'invalid_request', 'text must be 1 to 2,000 characters, with no broken character.');
    const deadlineAt = deadline();
    await d.ready();

    const c = await q.hookConversation(d.db, id);
    if (!c || c.source !== 'eval') throw notFound();
    if (c.superseded) throw new ApiError(409, 'conversation_superseded', 'A newer conversation was started for this AWB.');

    const reply = await d.engine.handleCustomerMessage(id, body.data.text, { deadlineAt });
    return { messages: messages(reply.messages) };
  });
}

function lookupProblem(e: unknown, forgetKey: () => void): unknown {
  if (!(e instanceof TmsError)) return e;
  if (e.kind === 'key_rejected') {
    forgetKey();
    return new ApiError(401, 'tms_key_rejected', 'The TMS did not accept this key.');
  }
  if (e.kind === 'not_found' || e.kind === 'rejected') return new ApiError(404, 'ndr_not_found', 'No NDR found for this AWB.');
  return new ApiError(502, 'tms_unavailable', 'The TMS did not answer in time. Try again.');
}
