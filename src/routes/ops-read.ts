// What the console reads (section 9.7, "Reading"). The sign-in check is in ops.ts, before every route.
// A customer is always "Karthik P." and a masked phone here (section 11.1), and a write shows only the
// last 8 characters of its Idempotency-Key.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import pkg from '../../package.json' with { type: 'json' };
import type { Engine } from '../chat/engine.ts';
import { replyLanguage } from '../chat/language.ts';
import { missingDetails, RTO_REASON } from '../chat/proposals.ts';
import { STATES } from '../chat/states.ts';
import { type Lang, LANGS, render, type TemplateKey } from '../chat/templates.ts';
import { addDays, istDate, now } from '../clock.ts';
import type { Db } from '../db/client.ts';
import * as q from '../db/queries.ts';
import { currentVersion, perVersion } from '../live.ts';
import { maskPhones } from '../read/mask.ts';
import { isSlotOpen, type SlotCloses, SLOTS, validDays } from '../rules/dates.ts';
import type { OpsUser } from '../session.ts';
import { activeNow, type ChangePolicy, DEFAULT_POLICY } from '../write/policy.ts';
import { ApiError, parsed } from './errors.ts';
import { createMetrics } from './ops-metrics.ts';
import { idOf } from './ops.ts';

export type Alert = 'tms_key_rejected' | 'llm_credit' | 'llm_failing' | 'llm_cap' | 'no_sync';
export type Health = { sync: { on: boolean; last_success_at: string | null }; alerts: Alert[] };

export type ReadingDeps = {
  db: Db;
  engine: Engine;
  // The sync status and the red banners, from memory.
  health: () => Health;
  closes: SlotCloses;
  // DEMO_TOOLS_ENABLED
  demoTools: boolean;
  // The numbers of the Status page that are in memory.
  status: () => object;
  // MAX_AUTO_OPEN
  maxAutoOpen: number;
  // GO_LIVE_AT and WA_MESSAGE_PRICE_INR, for the metrics.
  goLiveAt: Date;
  messagePriceInr: number;
  // CHAT_DEADLINE_MS
  deadlineMs: number;
};

const NO_SYNC_AFTER_MS = 30 * 60_000;

export function consoleHealth(s: {
  sync: { startedAt: number | null; lastSuccessAt: number | null };
  keyRejectedAt: number | null;
  llmOff: 'credit' | 'cap' | 'paused' | null;
}): Health {
  const { startedAt, lastSuccessAt } = s.sync;
  const alerts: Alert[] = [];
  // A sync that worked after the refusal means the key is good again.
  if (s.keyRejectedAt !== null && s.keyRejectedAt >= (lastSuccessAt ?? 0)) alerts.push('tms_key_rejected');
  if (s.llmOff) alerts.push(({ credit: 'llm_credit', cap: 'llm_cap', paused: 'llm_failing' } as const)[s.llmOff]);
  if (startedAt !== null && now().getTime() - Math.max(startedAt, lastSuccessAt ?? 0) > NO_SYNC_AFTER_MS) alerts.push('no_sync');
  return { sync: { on: startedAt !== null, last_success_at: lastSuccessAt === null ? null : new Date(lastSuccessAt).toISOString() }, alerts };
}

const REASONS = ['CUSTOMER_NOT_REACHABLE', 'ADDRESS_ISSUE', 'FUTURE_DELIVERY_REQUESTED', 'CUSTOMER_REFUSED', 'COD_NOT_READY', 'OTHER'] as const;
const PER_PAGE = 50;

const ListQuery = z.strictObject({
  needs_human: z.enum(['true', 'false']).optional(),
  state: z.string().transform((v) => v.split(',')).pipe(z.array(z.enum(STATES))).optional(),
  mode: z.enum(['agent', 'human', 'me']).optional(),
  reason: z.enum(REASONS).optional(),
  language: z.enum(LANGS).optional(),
  brand: z.string().max(100).optional(),
  outcome: z.enum(['reattempt', 'address_updated', 'prepaid', 'rto', 'opted_out', 'none']).optional(),
  source: z.enum(['live', 'demo', 'eval']).optional(),
  q: z.string().trim().max(40).optional(),
  sort: z.enum(['oldest', 'newest']).default('oldest'),
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  per_page: z.coerce.number().int().min(1).max(PER_PAGE).default(PER_PAGE),
});

const PROBLEMS = ['needs_human', 'unknown', 'rejected'] as const;
const WritesQuery = z.strictObject({
  status: z.string().transform((v) => v.split(',')).pipe(z.array(z.enum(PROBLEMS))).default([...PROBLEMS]),
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  per_page: z.coerce.number().int().min(1).max(PER_PAGE).default(PER_PAGE),
});

const ShipmentsQuery = z.strictObject({
  // The only list of shipments there is.
  contacted: z.literal('false'),
  brand: z.string().max(100).optional(),
  reason: z.enum(REASONS).optional(),
  why: z.enum(['opted_out', 'not_pilot', 'old_customer', 'limit', 'waiting']).optional(),
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  per_page: z.coerce.number().int().min(1).max(PER_PAGE).default(PER_PAGE),
});

const DAYS_SHOWN = 7;
const MetricsQuery = z.strictObject({
  from: z.iso.date('Choose a day.').optional(),
  to: z.iso.date('Choose a day.').optional(),
  brand: z.string().max(100).optional(),
  source: z.string().transform((v) => v.split(',')).pipe(z.array(z.enum(['live', 'demo', 'eval']))).optional(),
});

const FROM = { customer: 'customer', agent: 'bot', human: 'team' } as const;
const KEY_END = 8;
const LAST_MESSAGE_LENGTH = 80;
const OPEN = new Set(['queued', 'sending', 'unknown']);

export function shortName(name: string): string {
  const [first = '', ...rest] = name.trim().split(/\s+/);
  return rest.length ? `${first} ${[...rest.at(-1)!][0]}.` : first;
}

// The opening may be in two languages, one paragraph each: the first one counts.
const languageOf = (text: string, chatLanguage: Lang) => replyLanguage(text.split('\n\n')[0]!, chatLanguage, [...LANGS]);

// Fixed texts a person may insert. No `done.*`: only a confirmed write sends those (section 11.3).
const APPROVED: { key: TemplateKey; label: string }[] = [
  { key: 'ask.day_slot', label: 'Ask for a day and slot' },
  { key: 'ask.address', label: 'Ask for the full address' },
  { key: 'reply.money', label: 'No discounts or refunds' },
  { key: 'ask.stop_or_cancel', label: 'Stop messages, or cancel the parcel?' },
  { key: 'write.noted', label: 'Noted, not confirmed yet' },
  { key: 'reply.thanks', label: 'Thank you' },
];

export function readingRoutes(app: FastifyInstance, d: ReadingDeps, userOf: (req: FastifyRequest) => OpsUser): void {
  const needsPerson = perVersion(() => q.needsPersonCount(d.db));

  app.get('/api/ops/version', async () => {
    const version = currentVersion();
    return { version, needs_human: await needsPerson(), ...d.health() };
  });

  app.get('/api/ops/conversations', async (req) => {
    const f = parsed(ListQuery, req.query);
    const { total, rows } = await q.opsConversations(d.db, {
      needsPerson: f.needs_human === 'true',
      states: f.state?.join(',') ?? null,
      mode: f.mode === 'me' ? 'human' : (f.mode ?? null),
      holder: f.mode === 'me' ? userOf(req).id : null,
      reason: f.reason ?? null, language: f.language ?? null, brand: f.brand || null, outcome: f.outcome ?? null, source: f.source ?? null,
      awb: f.q || null, newest: f.sort === 'newest', limit: f.per_page, offset: (f.page - 1) * f.per_page,
    });
    return {
      total, page: f.page, per_page: f.per_page,
      conversations: rows.map((r) => ({
        id: r.id, awb: r.awb, brand: r.brand, customer: shortName(r.customer_name), phone: r.phone_masked,
        reason_code: r.reason_code, remark: r.courier_remark, language: r.reply_language, state: r.state, mode: r.mode, holder: r.holder,
        handoff_reason: r.handoff_reason, close_reason: r.close_reason, outcome: r.outcome, source: r.source,
        last_message: r.sender && { from: FROM[r.sender], by: r.message_by, text: [...maskPhones(r.body!)].slice(0, LAST_MESSAGE_LENGTH).join(''), at: r.message_at },
        waiting_since: r.waiting_since,
      })),
    };
  });

  app.get('/api/ops/conversations/:id', async (req) => {
    const id = idOf(req);
    const c = await q.opsConversation(d.db, id);
    if (!c) throw new ApiError(404, 'not_found', 'Not found.');
    const [messages, writes, asked, optedOut, user] = await Promise.all([
      q.opsMessages(d.db, id), q.opsWrites(d.db, c.shipment_id), q.lastBotProposal(d.db, id),
      q.shipmentOptedOut(d.db, c.shipment_id), q.opsUserById(d.db, userOf(req).id),
    ]);
    const opted_out = c.state === 'opted_out' || optedOut;
    const { booking, rto } = activeNow(writes);
    // Asked for after a booking, and not done since (section 10.4, "Requested change").
    const done = (a: q.Action) => writes.some((w) => w.kind === a.kind && w.created_at >= asked!.created_at && w.status !== 'cancelled' && w.status !== 'rejected');
    const requested = c.handoff_reason === 'change_after_booking' && asked && ['open', 'replaced'].includes(asked.status) ? asked.actions.filter((a) => !done(a)) : [];
    const { goals = [], date, slot, line1, landmark, pincode } = c.draft;
    const at = now();
    return {
      id, state: c.state, mode: c.mode, holder: c.holder, held_by_me: c.mode === 'human' && c.assigned_to === userOf(req).id,
      unchanged_since_takeover: c.unchanged_since_takeover,
      language: c.reply_language, source: c.source, outcome: c.outcome, handoff_reason: c.handoff_reason, close_reason: c.close_reason,
      next_action: c.next_action, next_action_at: c.next_action_at, opted_out, chat_url: `/c/${c.chat_token}`,
      viewer: { phone_access: user?.phone_access ?? false, demo_tools: d.demoTools },
      shipment: {
        id: c.shipment_id, awb: c.awb, brand: c.brand, allowed_actions: c.allowed_actions, customer: shortName(c.customer_name), phone: c.phone_masked,
        item: c.item_name, cod_amount: c.cod_amount, payment_mode: c.payment_mode, attempt_no: c.attempt_no, attempted_at: c.attempted_at,
        reason_code: c.reason_code, remark: c.courier_remark, line1: c.line1, landmark: c.landmark, city: c.city, pincode: c.pincode,
      },
      booking: booking ? { date: booking.body.date, slot: booking.body.slot } : null,
      returning: rto !== undefined,
      draft: { goals, date, slot, line1, landmark, pincode },
      missing: missingDetails(c.draft),
      proposal: asked?.status === 'open' ? { text: asked.confirm_text, actions: asked.actions } : null,
      requested,
      bookable: validDays(at)
        .map((day) => ({ date: day, slots: SLOTS.filter((s) => isSlotOpen(day, s, at, d.closes)) }))
        .filter((day) => day.slots.length > 0),
      rto_reasons: Object.values(RTO_REASON),
      approved_replies: opted_out ? [] : APPROVED.map((a) => ({ ...a, text: render(a.key, c.reply_language) })),
      write_running: writes.some((w) => w.kind !== 'opt_out' && OPEN.has(w.status)),
      write_unclear: writes.some((w) => w.kind !== 'opt_out' && w.status === 'needs_human'),
      writes: writes.map((w) => ({ ...w, id: w.id.slice(-KEY_END) })),
      messages: messages.map((m) => ({
        seq: m.seq, from: FROM[m.sender], by: m.by, text: maskPhones(m.body), at: m.created_at, language: languageOf(m.body, c.reply_language),
      })),
    };
  });

  app.get('/api/ops/conversations/:id/pincode/:pincode', async (req) => {
    await d.engine.pincodeCheck(idOf(req), (req.params as { pincode: string }).pincode, { deadlineAt: now().getTime() + d.deadlineMs });
    return { ok: true };
  });

  app.get('/api/ops/shipments/:id/timeline', async (req) => {
    const id = idOf(req);
    const rows = await q.shipmentTimeline(d.db, id);
    if (rows.length === 0 && !(await q.shipmentExists(d.db, id))) throw new ApiError(404, 'not_found', 'Not found.');
    return {
      events: rows.map(({ write_id, text, data, ...e }) => {
        const { write_id: _w, proposal_id: _p, ...rest } = data;
        return { ...e, write: write_id?.slice(-KEY_END) ?? null, text: text === null ? null : maskPhones(text), data: rest };
      }),
    };
  });

  // `id` is whole here, because settling a write needs it. The page shows only its last 8 characters.
  app.get('/api/ops/writes', async (req) => {
    const f = parsed(WritesQuery, req.query);
    const [counts, rows] = await Promise.all([
      q.problemCounts(d.db), q.problemWrites(d.db, { statuses: f.status.join(','), limit: f.per_page, offset: (f.page - 1) * f.per_page }),
    ]);
    return {
      total: f.status.reduce((sum, s) => sum + counts[s], 0), page: f.page, per_page: f.per_page, counts,
      writes: rows.map(({ customer_name, checked_by, checked_note, checked_at, ...r }) => ({
        ...r, customer: shortName(customer_name), checked: checked_by && { by: checked_by, note: checked_note, at: checked_at },
      })),
    };
  });

  app.get('/api/ops/shipments', async (req) => {
    const f = parsed(ShipmentsQuery, req.query);
    const { total, rows } = await q.notContacted(d.db, {
      maxOpen: d.maxAutoOpen, brand: f.brand || null, reason: f.reason ?? null, why: f.why ?? null, limit: f.per_page, offset: (f.page - 1) * f.per_page,
    });
    return {
      total, page: f.page, per_page: f.per_page,
      shipments: rows.map(({ id, awb, brand, customer_name, reason_code, courier_remark, attempt_no, attempted_at, why }) => ({
        id, awb, brand, customer: shortName(customer_name), reason_code, remark: courier_remark, attempt_no, attempted_at, why,
      })),
    };
  });

  const saved = perVersion(async () => ({
    possible_address_leaks: await q.possibleAddressLeaks(d.db),
    demo_backups_today: await q.demoClaimsSince(d.db, new Date(`${istDate()}T00:00:00+05:30`)),
    tms_change_policy: { ...DEFAULT_POLICY, ...(await q.getSetting<Partial<ChangePolicy>>(d.db, 'tms_change_policy')) },
  }));
  app.get('/api/ops/status', async () => ({ version: pkg.version, ...d.status(), ...(await saved()) }));

  const metrics = createMetrics(d);
  app.get('/api/ops/metrics', async (req) => {
    const f = parsed(MetricsQuery, req.query);
    const to = f.to ?? istDate();
    const from = f.from ?? addDays(to, 1 - DAYS_SHOWN);
    if (from > to) {
      const message = 'The first day is after the last day.';
      throw new ApiError(400, 'invalid_request', message, { from: message });
    }
    return metrics({ from, to, brand: f.brand || null, sources: f.source ?? null });
  });

  app.get('/api/ops/brands', async () => ({ brands: await q.allBrands(d.db) }));
}
