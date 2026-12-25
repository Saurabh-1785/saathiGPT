// What a signed-in console user can do (section 9.7, "Acting"). Every request needs the cookie. Every
// one that changes something also needs the header X-Requested-With: ops, which another website cannot
// send. The rules for the chat itself are in the engine; this file only checks shapes and rights.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Engine } from '../chat/engine.ts';
import { OpsActionBody } from '../chat/ops-action.ts';
import { sendFromTeam } from '../chat/send.ts';
import { now } from '../clock.ts';
import type { Cipher } from '../crypto.ts';
import * as q from '../db/queries.ts';
import type { OpsUser, Sessions } from '../session.ts';
import { phoneToShow } from '../sync/ingest.ts';
import type { Sync } from '../sync/poll.ts';
import { type TmsClient, TmsError, type TmsTenant } from '../tms/client.ts';
import { COOKIE, notSignedIn } from './auth.ts';
import { ApiError } from './errors.ts';
import { readingRoutes, type ReadingDeps } from './ops-read.ts';

export type OpsDeps = ReadingDeps & {
  engine: Engine;
  sync: Pick<Sync, 'startByHand'>;
  tms: TmsClient;
  tenantFor: (tenantId: string) => Promise<TmsTenant>;
  cipher: Cipher;
  sessions: Sessions;
  deadlineMs: number;
  ready: () => Promise<void>;
  // Also knows our own tenant; needed to start a chat.
  syncReady: () => Promise<void>;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BRAND_BODY_LIMIT = 16 * 1024;

const note = z.string().trim().min(1).max(500);
const Message = z.object({ text: z.string().trim().min(1).max(2000) });
const Close = z.object({ note });
const Settle = z.object({ in_tms: z.boolean(), note });
const minutes = z.number().int().min(1).max(1440);
const setOf = <T extends string>(values: readonly T[]) => z.array(z.enum(values)).transform((v) => [...new Set(v)]);
// Strict: there is no field that could allow a refund or a discount (section 8.11).
const Brand = z.strictObject({
  auto_contact: z.boolean(),
  tone: z.enum(['friendly', 'formal']),
  allowed_actions: setOf(['reattempt', 'address', 'prepaid', 'rto']),
  languages: setOf(['en', 'hinglish', 'hi', 'ta']).refine((v) => v.includes('en')),
  remind_after_min: minutes,
  handoff_after_min: minutes,
});
const rule = z.enum(['auto', 'human']);
const Policy = z.strictObject({
  second_reattempt: rule,
  rto_after_reattempt: rule,
  reattempt_after_rto: z.enum(['auto', 'human', 'recent']),
  second_address: rule,
});

export function parsed<T>(schema: z.ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body);
  if (result.success) return result.data;
  const fields = [...new Set(result.error.issues.map((i) => i.path.join('.') || 'the body'))].join(', ');
  throw new ApiError(400, 'invalid_request', `Missing or not valid: ${fields}.`);
}

export function idOf(req: FastifyRequest): string {
  const { id } = req.params as { id: string };
  if (!UUID.test(id)) throw new ApiError(404, 'not_found', 'Not found.');
  return id;
}

export async function opsRoutes(app: FastifyInstance, d: OpsDeps): Promise<void> {
  const users = new WeakMap<FastifyRequest, OpsUser>();
  const userOf = (req: FastifyRequest) => users.get(req)!;
  const deadlineAt = () => now().getTime() + d.deadlineMs;

  // Before the body is read. Looking at a full phone number is a GET, but it is written on the timeline.
  app.addHook('onRequest', async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const user = d.sessions.read(req.cookies[COOKIE]);
    if (!user) throw notSignedIn();
    const changes = req.method !== 'GET' || req.routeOptions.url === '/api/ops/shipments/:id/phone';
    if (changes && req.headers['x-requested-with'] !== 'ops') throw new ApiError(403, 'not_allowed', 'The X-Requested-With header is missing.');
    users.set(req, user);
    await d.ready();
  });

  readingRoutes(app, d, userOf);

  const adminOnly = async (req: FastifyRequest) => {
    if (userOf(req).role !== 'admin') throw new ApiError(403, 'not_allowed', 'Only an admin can change settings.');
  };

  app.post('/api/ops/shipments/:id/start', async (req, reply) => {
    const id = idOf(req);
    await d.syncReady();
    const conversationId = await orUnavailable(d.sync.startByHand(id, deadlineAt()));
    reply.status(201);
    return { conversation_id: conversationId };
  });

  app.post('/api/ops/conversations/:id/takeover', async (req) => {
    await d.engine.takeOver(idOf(req), userOf(req));
    return { mode: 'human' };
  });

  app.post('/api/ops/conversations/:id/release', async (req) => {
    const { state } = await d.engine.handBack(idOf(req), userOf(req));
    return { mode: 'agent', state };
  });

  app.post('/api/ops/conversations/:id/messages', async (req, reply) => {
    const saved = await sendFromTeam(d.db, idOf(req), userOf(req), parsed(Message, req.body).text);
    reply.status(201);
    return saved;
  });

  app.post('/api/ops/conversations/:id/actions', async (req) => d.engine.opsAction(idOf(req), userOf(req), parsed(OpsActionBody, req.body), { deadlineAt: deadlineAt() }));

  app.post('/api/ops/conversations/:id/close', async (req) => {
    await d.engine.closeByOps(idOf(req), userOf(req), parsed(Close, req.body).note);
    return { state: 'closed' };
  });

  app.post('/api/ops/conversations/:id/run-timer', async (req) => {
    if (!d.demoTools) throw new ApiError(404, 'not_found', 'Not found.');
    const action = await d.engine.onTimer(idOf(req), true);
    if (!action) throw new ApiError(409, 'wrong_state', 'This chat has no reminder or hand-off waiting.');
    return { action };
  });

  app.post('/api/ops/writes/:id/settle', async (req) => {
    const body = parsed(Settle, req.body);
    await d.engine.settleWrite(idOf(req), userOf(req), body.in_tms, body.note);
    return { status: body.in_tms ? 'confirmed' : 'rejected' };
  });

  app.get('/api/ops/shipments/:id/phone', async (req) => {
    const id = idOf(req);
    const user = await q.opsUserById(d.db, userOf(req).id);
    if (!user?.phone_access) throw new ApiError(403, 'not_allowed', 'This account cannot see phone numbers.');
    const s = await q.shipmentPhone(d.db, id);
    if (!s) throw new ApiError(404, 'not_found', 'Not found.');
    const phone = s.phone_enc ? d.cipher.decrypt(s.phone_enc) : await phoneFromTms(id, s);
    await q.insertEvent(d.db, { tenantId: s.tenant_id, shipmentId: id, type: 'phone_viewed', actor: 'human', opsUserId: userOf(req).id });
    return { phone };
  });

  // Shipments saved before task 13 have no phone: read it once and keep it, encrypted.
  async function phoneFromTms(shipmentId: string, s: { tenant_id: string; awb: string }): Promise<string> {
    const ndr = await orUnavailable(d.tms.findNdr(await d.tenantFor(s.tenant_id), s.awb, { priority: 2, deadlineAt: deadlineAt() }));
    if (!ndr) throw new ApiError(404, 'not_found', 'The TMS has no phone for this shipment.');
    const phone = phoneToShow(ndr.customer.phone);
    await q.savePhone(d.db, shipmentId, d.cipher.encrypt(phone));
    return phone;
  }

  app.put('/api/ops/brands/:key', { preHandler: adminOnly, bodyLimit: BRAND_BODY_LIMIT }, async (req) => {
    const settings = parsed(Brand, req.body);
    const { key } = req.params as { key: string };
    if (!(await q.saveBrandSettings(d.db, key, settings))) throw new ApiError(404, 'not_found', 'Not found.');
    return settings;
  });

  app.put('/api/ops/settings/tms-change-policy', { preHandler: adminOnly }, async (req) => {
    const policy = parsed(Policy, req.body);
    await q.saveSetting(d.db, 'tms_change_policy', policy);
    return policy;
  });
}

async function orUnavailable<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (e) {
    if (e instanceof TmsError) throw new ApiError(502, 'tms_unavailable', 'The TMS did not answer in time. Try again.');
    throw e;
  }
}
