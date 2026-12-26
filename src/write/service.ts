// The only code that sends TMS writes (sections 3.3, 5.3 to 5.6).
//
// Why a lost response can never make two bookings:
// - One "yes" makes one tms_writes row (unique index one_write_per_yes).
// - The row id is the Idempotency-Key. It is never regenerated; every retry sends the same
//   key and the same frozen body, and the TMS answers a repeated key with the first result.
// - Only one write per shipment may be sending or unknown (unique index one_write_in_flight),
//   and no new automatic write is accepted while one is unknown or needs_human (policy.ts).
// - The lease is renewed before every call; a copy that lost it does not send or save.
// - When retries run out we read the shipment back. If it is still unclear, a person decides.
//   Only an opt-out goes on: at every full hour, with its key, until the TMS confirms it. Twice is harmless.
// - While the TMS refuses our key, every write waits for the next full hour, with its key. While it refuses
//   connections, a write is tried 5 times, one minute apart, and then at every full hour.
// - In the background the scheduler retries the same row, with the same key, and claims it first,
//   so two app copies never send it at the same time.
import { nextFullHour, now } from '../clock.ts';
import { heldChat, inProgress, Refusal } from '../chat/refusal.ts';
import { canMove, type State } from '../chat/states.ts';
import type { Db } from '../db/client.ts';
import * as q from '../db/queries.ts';
import { log } from '../log.ts';
import { maskText } from '../read/mask.ts';
import type { OpsUser } from '../session.ts';
import type { TmsClient, TmsTenant } from '../tms/client.ts';
import type { Priority } from '../tms/limiter.ts';
import { checkBeforeWrite, DEFAULT_CLOSES, type Slot, type SlotCloses } from '../rules/dates.ts';
import { compareWithTms } from '../tms/readback.ts';
import type { Shipment } from '../tms/schemas.ts';
import { createLocks, type Lease } from './lock.ts';
import { activeNow, type ChangePolicy, decideAll, DEFAULT_POLICY, PERSON_POLICY } from './policy.ts';

export type Timing = {
  retryWaitsMs: number[];
  // A read-back starts with at least this much time left before the deadline.
  readbackReserveMs: number;
  leaseRetryMs: number;
  callTimeoutMs: number;
  // Waits after background tries 1 to 4 (section 5.4). The first wait, 30 s, comes before try 1.
  backgroundWaitsMs: number[];
  // How long one background run may take, waiting for its turn included.
  backgroundRunMs: number;
  // How long an open write may hold back the opt-out after a STOP (section 3.6, step 3).
  lastTryMs: number;
};

export const DEFAULT_TIMING: Timing = {
  retryWaitsMs: [500, 1000, 2000, 4000],
  readbackReserveMs: 6000,
  leaseRetryMs: 250,
  callTimeoutMs: 5000,
  backgroundWaitsMs: [60_000, 120_000, 240_000, 360_000],
  backgroundRunMs: 30_000,
  lastTryMs: 10_000,
};

// First background retry after the request gave up (section 5.4). The scheduler does the rest.
export const BACKGROUND_FIRST_WAIT_MS = 30_000;
const BACKGROUND_TRIES = 5;
// The TMS did not take the connection, so nothing was sent. The next background try comes this much later;
// after REFUSED_TRIES of them, at the next full hour each time.
const REFUSED_WAIT_MS = 60_000;
const REFUSED_TRIES = 5;
// A row in `sending` is checked this long after the call started, in case no result is ever saved.
const SENDING_CHECK_MS = 30_000;
// How long a background run may keep a claimed row before another copy may take it.
const CLAIM_MS = 90_000;
// After a restart, a write first sent longer ago than this is read back, not sent again (section 3.3).
const OLD_WRITE_MS = 15 * 60_000;

// `background`: one try per due time, then the next wait or the final read-back.
// `readBackOnly`: no send at all, one read-back; for an old write after a restart.
// `once`: one try, then a read-back; the last try before an opt-out.
export type RunContext = { deadlineAt: number; priority: Priority; background?: boolean; readBackOnly?: boolean; once?: boolean };
// Our own code for a booking that was never sent, because its slot had closed by then (section 8.2).
export const DATE_PASSED = 'DATE_PASSED';
// `code` is the TMS error code of the last try, such as BAD_DATE, when there was one, or DATE_PASSED.
export type RunResult = { id: string; kind: q.WriteKind; status: string; optedOut: boolean; code?: string };
export type AcceptResult =
  | { verdict: 'go'; writes: q.WriteRow[]; repeat: string[] }
  | { verdict: 'human'; reason: 'write_in_progress' | 'needs_human' | 'policy' }
  | { verdict: 'already_answered' }
  // A person took the chat over first, so the bot accepts nothing (section 3.5).
  | { verdict: 'human_mode' }
  | { verdict: 'opted_out' };
// `settled`: every write of that "yes" is final now, so the chat can be told.
export type DueResult = { conversationId: string | null; settled: boolean };

const OPEN = new Set(['queued', 'sending', 'unknown']);
const FINAL = new Set(['confirmed', 'rejected', 'cancelled', 'needs_human']);
// What the TMS holds after each kind of write (docs/tms-findings.md), for one a person confirmed by hand.
const HELD_AFTER: Record<q.WriteKind, { status?: string; payment_mode?: string }> = {
  reattempt: { status: 'REATTEMPT_SCHEDULED' }, rto: { status: 'RTO_CONFIRMED' }, prepaid: { payment_mode: 'PREPAID_PENDING' }, address: {}, opt_out: {},
};
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const jitter = (ms: number) => Math.round(ms * (0.7 + Math.random() * 0.6));

export function createWriteService(deps: {
  db: Db;
  tms: TmsClient;
  tenantFor: (tenantId: string) => Promise<TmsTenant>;
  instanceId: string;
  timing?: Partial<Timing>;
  closes?: SlotCloses;
  // Tells the scheduler when a write is due next; null when it needs nothing more.
  onDue?: (writeId: string, at: Date | null, tenantId: string) => void;
}) {
  const { db, tms } = deps;
  const timing: Timing = { ...DEFAULT_TIMING, ...deps.timing };
  const closes = deps.closes ?? DEFAULT_CLOSES;
  const locks = createLocks(db, deps.instanceId, timing.leaseRetryMs);
  // Background tries of a write in a row that met a refused connection. Only in memory: after a restart the
  // write keeps its due time, and may get the tries one minute apart once more.
  const refusedTries = new Map<string, number>();

  async function current(id: string, optedOut = false): Promise<RunResult> {
    const w = (await q.getWrite(db, id))!;
    return { id, kind: w.kind, status: w.status, optedOut, ...(w.last_error ? { code: w.last_error } : {}) };
  }

  // Section 4.7, plus the rules of section 5.6, in one transaction.
  async function acceptYes(a: { conversationId: string; proposalId: string; messageId: string }): Promise<AcceptResult> {
    return db.begin(async (tx) => {
      const conv = await q.lockConversation(tx, a.conversationId);
      // No write after STOP, from the bot or from ops (section 3.6).
      if (conv && (await q.shipmentOptedOut(tx, conv.shipment_id))) return { verdict: 'opted_out' };
      if (conv?.mode === 'human') return { verdict: 'human_mode' };
      const proposal = await q.getProposal(tx, a.proposalId);
      if (!conv || !proposal || proposal.status !== 'open' || proposal.conversation_id !== a.conversationId) {
        return { verdict: 'already_answered' };
      }
      await q.lockShipment(tx, conv.shipment_id);
      const past = await q.shipmentWrites(tx, conv.shipment_id);
      const policy = { ...DEFAULT_POLICY, ...(await q.getSetting<Partial<ChangePolicy>>(tx, 'tms_change_policy')) };
      const decision = decideAll(proposal.actions, past, policy, now());
      if (decision.verdict === 'human') return decision;

      for (const id of decision.cancel) {
        await q.cancelWrite(tx, id);
        await q.insertEvent(tx, {
          tenantId: conv.tenant_id, shipmentId: conv.shipment_id, conversationId: a.conversationId, writeId: id,
          type: 'tms_write_cancelled', actor: 'agent', data: { write_id: id, replaced_by: a.proposalId },
        });
      }
      const writes = await q.acceptProposal(tx, a, decision.send.map((x) => x.kind));
      return { verdict: 'go', writes, repeat: decision.repeat };
    });
  }

  // An action of a console user who holds the chat (section 3.5): the same rows, lock and retries as a
  // customer's "yes". While any earlier write is open or unclear it is refused, so it can never cancel or
  // overtake a write the customer accepted. `replace` is needed to change or cancel a confirmed booking.
  // Throws a Refusal; then nothing is saved. `repeat`: the TMS already holds exactly this.
  async function acceptFromPerson(a: {
    conversationId: string; user: OpsUser; action: q.Action; text: string; replace: boolean;
  }): Promise<{ writes: q.WriteRow[]; repeat: string[] }> {
    return db.begin(async (tx) => {
      const conv = await heldChat(tx, a.conversationId, a.user);
      await q.lockShipment(tx, conv.shipment_id);
      const past = await q.shipmentWrites(tx, conv.shipment_id);
      if (past.some((w) => w.kind !== 'opt_out' && OPEN.has(w.status)) || !canMove(conv.state as State, 'writing', 'ops_action')) throw inProgress();
      const decision = decideAll([a.action], past, PERSON_POLICY, now());
      if (decision.verdict === 'human') {
        throw new Refusal('write_in_progress', 'An earlier change is still unclear. First settle it under TMS problems.');
      }
      if (decision.send.length === 0) return { writes: [], repeat: decision.repeat };
      const { booking } = activeNow(past);
      if (booking && !a.replace && (a.action.kind === 'reattempt' || a.action.kind === 'rto')) {
        throw new Refusal('wrong_state', `Delivery is booked for ${booking.body.date}, ${booking.body.slot}. Send "replace": true to replace it.`);
      }
      await q.closeOpenProposal(tx, a.conversationId, 'replaced');
      const proposalId = await q.insertProposal(tx, { conversationId: a.conversationId, actions: [a.action], confirmText: a.text, origin: 'human' });
      return { writes: await q.acceptProposal(tx, { conversationId: a.conversationId, proposalId, opsUserId: a.user.id }), repeat: [] };
    });
  }

  // Section 5.3, rows 12 and 13: a person looked in the TMS. Nothing is sent.
  async function settleByHand(a: { writeId: string; user: OpsUser; inTms: boolean; note: string }): Promise<q.OutboxRow> {
    return db.begin(async (tx) => {
      const w = await q.getWrite(tx, a.writeId);
      if (!w) throw new Refusal('not_found', 'Not found.');
      await q.lockShipment(tx, w.shipment_id);
      if (!(await q.settleWrite(tx, w.id, a.inTms))) throw new Refusal('wrong_state', 'Only a change that needs checking can be settled.');
      if (a.inTms) await q.updateShipmentFromTms(tx, w.shipment_id, w.kind, w.body, HELD_AFTER[w.kind]);
      await q.insertEvent(tx, {
        tenantId: w.tenant_id, shipmentId: w.shipment_id, conversationId: w.conversation_id, writeId: w.id,
        type: a.inTms ? 'tms_write_confirmed' : 'tms_write_rejected', actor: 'human', opsUserId: a.user.id,
        data: { write_id: w.id, kind: w.kind, note: maskText(a.note, [w.customer_name]), ...(a.inTms ? { confirmed_by: 'human' } : {}) },
      });
      return w;
    });
  }

  // Runs the writes of one "yes" in step order. A rejected step, or an opt-out, cancels the
  // later steps that were never sent. A step that is still unclear leaves the later ones queued.
  async function runWrites(ids: string[], ctx: RunContext): Promise<RunResult[]> {
    const results: RunResult[] = [];
    let stop: 'cancel' | 'wait' | null = null;
    for (const id of ids) {
      if (stop === 'cancel') results.push(await cancelIfUnsent(id));
      else if (stop === 'wait') results.push(await current(id));
      else {
        const r = await runWrite(id, ctx);
        results.push(r);
        if (r.optedOut || r.status === 'rejected') stop = 'cancel';
        else if (r.status !== 'confirmed') stop = 'wait';
      }
    }
    return results;
  }

  // STOP (section 3.6, step 3). The TMS refuses every other write after an opt-out, so a write the customer
  // already accepted gets one more try with its own key, then a read-back. Then the opt-out goes out,
  // whatever came of it. An unclear write keeps its background retries.
  async function sendOptOuts(ids: string[], ctx: RunContext): Promise<void> {
    await Promise.all(ids.map(async (id) => {
      const { shipment_id } = (await q.getWrite(db, id))!;
      try {
        const open = await q.unsettledWrites(db, shipment_id);
        await runWrites(open, { ...ctx, once: true, deadlineAt: now().getTime() + timing.lastTryMs });
      } catch (error) {
        log.error('last_try_failed', { error });
      }
      await runWrites([id], ctx);
    }));
  }

  async function cancelIfUnsent(id: string): Promise<RunResult> {
    const w = (await q.getWrite(db, id))!;
    if (w.status === 'queued' && w.attempts === 0) {
      await q.cancelWrite(db, id);
      await q.insertEvent(db, {
        tenantId: w.tenant_id, shipmentId: w.shipment_id, conversationId: w.conversation_id, writeId: id,
        type: 'tms_write_cancelled', actor: 'agent', data: { write_id: id, reason: 'earlier_step_failed' },
      });
    }
    return current(id);
  }

  async function runWrite(id: string, ctx: RunContext): Promise<RunResult> {
    const w = await q.getWrite(db, id);
    if (!w) throw new Error('no such write');
    if (FINAL.has(w.status)) return current(id);
    const tenant = await deps.tenantFor(w.tenant_id);
    // Opt-outs skip the shipment lock: the shared key makes a second one harmless (section 5.3).
    const result = w.kind === 'opt_out'
      ? await sendLoop(id, tenant, ctx, null)
      : await locks.withLease(w.shipment_id, ctx.deadlineAt, (lease) => (lease ? sendLoop(id, tenant, ctx, lease) : current(id)));
    await scheduleNext(id);
    return result;
  }

  // Every open write keeps a due time, so the scheduler of any app copy finds it.
  async function scheduleNext(id: string): Promise<void> {
    const w = (await q.getWrite(db, id))!;
    if (!OPEN.has(w.status)) {
      refusedTries.delete(id);
      return deps.onDue?.(id, null, w.tenant_id);
    }
    let at = w.next_attempt_at;
    if (!at) {
      at = new Date(now().getTime() + BACKGROUND_FIRST_WAIT_MS);
      await q.setNextAttempt(db, id, at);
    }
    deps.onDue?.(id, at, w.tenant_id);
  }

  function afterRefused(id: string, ctx: RunContext): Date {
    const tries = (refusedTries.get(id) ?? 0) + (ctx.background ? 1 : 0);
    refusedTries.set(id, tries);
    return tries < REFUSED_TRIES ? new Date(now().getTime() + REFUSED_WAIT_MS) : nextFullHour();
  }

  // Called by the scheduler when a write is due (sections 3.3, 5.3 row 8, 5.4).
  // `atStart`: the read-back of old unclear writes, before anything else after a start.
  async function retryDue(id: string, opts: { atStart?: boolean } = {}): Promise<DueResult | null> {
    const t = now().getTime();
    if (!(await q.claimWrite(db, id, now(), new Date(t + CLAIM_MS), opts.atStart ?? false))) {
      // Another copy has it, or it is already final; in that case the chat may still need telling.
      const w = await q.getWrite(db, id);
      if (!w) return null;
      if (OPEN.has(w.status)) {
        deps.onDue?.(id, w.next_attempt_at, w.tenant_id);
        return null;
      }
      return { conversationId: w.conversation_id, settled: await allFinal(w) };
    }
    let w = (await q.getWrite(db, id))!;
    const steps = w.proposal_id ? await q.proposalWrites(db, w.proposal_id) : [];
    const earlier = steps.filter((s) => s.step < w.step);
    if (earlier.some((s) => s.status === 'rejected' || s.status === 'cancelled' || s.status === 'needs_human')) {
      await cancelIfUnsent(id);
      return { conversationId: w.conversation_id, settled: await allFinal(w) };
    }
    if (earlier.some((s) => s.status !== 'confirmed')) {
      // The earlier step runs this one when it is confirmed.
      await q.setNextAttempt(db, id, null);
      deps.onDue?.(id, null, w.tenant_id);
      return null;
    }

    if (w.status === 'sending') {
      // A copy may still be waiting for the answer. Its lease says so; an opt-out has none.
      if (w.kind !== 'opt_out' && !(await q.leaseExpired(db, w.shipment_id))) {
        await q.setNextAttempt(db, id, new Date(t + SENDING_CHECK_MS));
        deps.onDue?.(id, new Date(t + SENDING_CHECK_MS), w.tenant_id);
        return null;
      }
      if (await q.sendingToUnknown(db, id)) {
        await q.insertEvent(db, {
          tenantId: w.tenant_id, shipmentId: w.shipment_id, conversationId: w.conversation_id, writeId: id,
          type: 'tms_write_retry', actor: 'worker', data: { write_id: id, kind: w.kind, reason: 'restart' },
        });
      }
      w = (await q.getWrite(db, id))!;
    }

    const old = (opts.atStart ?? false) && w.status === 'unknown' && w.first_sent_at !== null && w.first_sent_at.getTime() < t - OLD_WRITE_MS;
    const ctx: RunContext = { deadlineAt: t + timing.backgroundRunMs, priority: 4, background: true, readBackOnly: old };
    const first = await runWrite(id, ctx);
    if (first.status === 'confirmed') {
      const later = steps.filter((s) => s.step > w.step && s.status === 'queued').map((s) => s.id);
      if (later.length) await runWrites(later, { ...ctx, readBackOnly: false });
    } else if (first.status === 'rejected' || first.optedOut) {
      for (const s of steps.filter((x) => x.step > w.step)) await cancelIfUnsent(s.id);
    }
    return { conversationId: w.conversation_id, settled: await allFinal(w) };
  }

  async function allFinal(w: q.OutboxRow): Promise<boolean> {
    if (!w.proposal_id) return FINAL.has((await q.getWrite(db, w.id))!.status);
    return (await q.proposalWrites(db, w.proposal_id)).every((s) => FINAL.has(s.status));
  }

  async function sendLoop(id: string, tenant: TmsTenant, ctx: RunContext, lease: Lease | null): Promise<RunResult> {
    const w = (await q.getWrite(db, id))!;
    if (FINAL.has(w.status)) return current(id);

    const readbackBy = ctx.deadlineAt - timing.readbackReserveMs;
    const sendBy = readbackBy - timing.callTimeoutMs;
    // `sending` here means that a copy stopped before it saved an answer.
    let unclear = w.status === 'unknown' || w.status === 'sending';
    let tooLate = false;
    let optedOut = false;
    let attempts = w.attempts;
    let lastProblem: string | null = null;
    // A background try that only repeats the last one adds nothing to the timeline, however long the outage
    // lasts: the key or the connection was refused before too, or it is one of the hourly tries of an opt-out.
    const repeats = ctx.background === true && (w.kind === 'opt_out' && w.background_tries >= BACKGROUND_TRIES
      || w.last_error === 'key_rejected' || (w.last_error === 'refused' && w.kind !== 'opt_out'));

    const event = (type: string, actor: 'agent' | 'tms' | 'worker', data: Record<string, unknown>) =>
      q.insertEvent(db, {
        tenantId: w.tenant_id, shipmentId: w.shipment_id, conversationId: w.conversation_id, writeId: id,
        type, actor, data: { write_id: id, kind: w.kind, ...data },
      });
    // An open row always gets a due time, so a copy that stops here leaves it for the scheduler.
    const save = (r: Omit<Parameters<typeof q.saveWriteResult>[1], 'writeId' | 'lease'>) =>
      q.saveWriteResult(db, {
        writeId: id, lease: lease && { holder: lease.holder, fence: lease.fence },
        ...r,
        nextAttemptAt: r.nextAttemptAt ?? (OPEN.has(r.status) ? new Date(now().getTime() + BACKGROUND_FIRST_WAIT_MS) : null),
      });
    const beforeSend = async () => {
      // Section 8.2: the slot may have closed since the customer was asked, or while the call waited for its
      // turn. A booking that may already be in the TMS is still asked for again, with its own key.
      tooLate = w.kind === 'reattempt' && !unclear && !checkBeforeWrite(String(w.body.date), w.body.slot as Slot, now(), closes);
      if (tooLate) return false;
      if (lease && !(await locks.renew(lease))) return false;
      await q.markWriteSending(db, id, lease?.fence ?? null, new Date(now().getTime() + SENDING_CHECK_MS));
      attempts++;
      if (!repeats) {
        await event(attempts === 1 ? 'tms_write_started' : 'tms_write_retry', 'agent', {
          try: attempts, reason: lastProblem, ...(ctx.background ? { phase: 'background' } : {}),
        });
      }
      return true;
    };

    const confirm = async (shipment: Shipment | null, by: 'response' | 'retry' | 'readback'): Promise<RunResult> => {
      if (!(await save({ status: 'confirmed', confirmedBy: by, tmsResponse: shipment ?? undefined }))) return current(id, optedOut);
      if (shipment) await q.updateShipmentFromTms(db, w.shipment_id, w.kind, w.body, shipment);
      await event('tms_write_confirmed', 'tms', { confirmed_by: by });
      return { id, kind: w.kind, status: 'confirmed', optedOut };
    };

    const readBack = async (): Promise<{ match: boolean; shipment?: Shipment }> => {
      try {
        const shipment = await tms.getShipment(tenant, w.awb, {
          priority: ctx.priority,
          deadlineAt: ctx.deadlineAt,
          beforeSend: lease ? () => locks.renew(lease) : undefined,
        });
        const result = compareWithTms(w.kind, w.body, shipment);
        if (!repeats) await event('tms_readback', 'worker', { result });
        return { match: result === 'match', shipment };
      } catch {
        if (!repeats) await event('tms_readback', 'worker', { result: 'cannot_tell' });
        return { match: false };
      }
    };

    // After an unclear try, a refusal may only mean "already done", so read back first.
    const settleAfterUnclear = async (status: number, code: string): Promise<RunResult> => {
      const rb = await readBack();
      if (rb.match) return confirm(rb.shipment!, 'readback');
      await save({ status: 'needs_human', lastHttp: status, lastError: code });
      await event('tms_write_failed', 'worker', { status, code, reason: 'refused_after_unclear_try' });
      log.warn('write_needs_human', { awb: w.awb, status, code });
      return { id, kind: w.kind, status: 'needs_human', optedOut };
    };

    const saveOptOut = async () => {
      optedOut = true;
      await q.saveOptOutForShipment(db, w.shipment_id, w.conversation_id);
      await event('customer_opted_out', 'tms', { source: 'tms_409_opted_out' });
    };

    const giveUp = async (reason: string): Promise<RunResult> => {
      await save({ status: 'needs_human' });
      await event('tms_write_failed', 'worker', { reason });
      log.warn('write_needs_human', { awb: w.awb, code: reason });
      return { id, kind: w.kind, status: 'needs_human', optedOut };
    };

    // After a restart, a write first sent long ago is read back, never sent again (section 3.3).
    if (ctx.readBackOnly) {
      const rb = await readBack();
      return rb.match ? confirm(rb.shipment!, 'readback') : giveUp('old_write_not_in_tms');
    }

    // In the background each due time is one try, and so is the last one before an opt-out; inside a request, up to 4 retries.
    let unclearThisRun = false;
    const lastTry = ctx.background || ctx.once ? 0 : timing.retryWaitsMs.length;
    tries: for (let tryNo = 0; tryNo <= lastTry; tryNo++) {
      if (tryNo > 0) {
        const wait = jitter(timing.retryWaitsMs[tryNo - 1]!);
        // Skip a retry that could run past the point where the read-back must start.
        if (now().getTime() + wait > sendBy) break;
        await sleep(wait);
      }
      const res = await tms.write(tenant, w.kind, w.awb, w.body, id, {
        priority: ctx.priority,
        deadlineAt: tryNo === 0 ? ctx.deadlineAt - timing.callTimeoutMs : sendBy,
        beforeSend,
      });
      if (res.outcome !== 'not_sent') refusedTries.delete(id); // the TMS answered, or at least took the connection

      switch (res.outcome) {
        case 'ok':
          return confirm(res.shipment, attempts === 1 ? 'response' : 'retry');

        case 'rejected':
          if (unclear) return settleAfterUnclear(res.status, res.code);
          await save({ status: 'rejected', lastHttp: res.status, lastError: res.code });
          await event('tms_write_rejected', 'tms', { status: res.status, code: res.code });
          return { id, kind: w.kind, status: 'rejected', optedOut, code: res.code };

        case 'conflict':
          if (res.code === 'OPTED_OUT') {
            await saveOptOut();
            if (w.kind === 'opt_out') return confirm(null, attempts === 1 ? 'response' : 'retry');
            if (unclear) return settleAfterUnclear(res.status, res.code);
            await save({ status: 'rejected', lastHttp: res.status, lastError: res.code });
            await event('tms_write_rejected', 'tms', { status: res.status, code: res.code });
            return { id, kind: w.kind, status: 'rejected', optedOut };
          }
          unclear = true;
          unclearThisRun = true;
          lastProblem = `409 ${res.code}`;
          await save({ status: 'unknown', lastHttp: res.status, lastError: res.code });
          continue;

        case 'unclear':
          unclear = true;
          unclearThisRun = true;
          lastProblem = res.status ? `${res.status} ${res.error}` : res.error;
          await save({ status: 'unknown', lastHttp: res.status ?? null, lastError: res.error });
          continue;

        case 'not_sent':
          if (tooLate) {
            await save({ status: 'rejected', lastError: DATE_PASSED });
            await event('tms_write_rejected', 'worker', { code: DATE_PASSED });
            return { id, kind: w.kind, status: 'rejected', optedOut, code: DATE_PASSED };
          }
          if (res.reason === 'lease_lost') return current(id, optedOut);
          if (res.reason === 'deadline') break tries;
          // An opt-out counts a refused connection as a try, so it follows the same waits and shows as a problem.
          if (res.reason === 'refused' && w.kind === 'opt_out') {
            unclear = true;
            unclearThisRun = true;
            lastProblem = res.reason;
            await save({ status: 'unknown', lastError: res.reason });
            continue;
          }
          // 429 or refused: the TMS did not act on it, so this try does not count.
          attempts--;
          lastProblem = res.reason;
          await save({
            status: unclear ? 'unknown' : 'queued',
            undoAttempt: true,
            ...(res.reason === 'refused'
              ? { nextAttemptAt: afterRefused(id, ctx), lastError: res.reason }
              : { nextAttemptAt: new Date(now().getTime() + res.retryAfterMs!) }),
          });
          continue;

        case 'key_rejected':
          await save({ status: unclear ? 'unknown' : 'queued', undoAttempt: true, lastHttp: res.status, lastError: 'key_rejected', nextAttemptAt: nextFullHour() });
          await q.setTenantKeyStatus(db, w.tenant_id, 'rejected');
          log.error('tms_key_rejected', { status: res.status });
          return current(id, optedOut);
      }
    }

    if (!unclear) return current(id, optedOut);
    if (ctx.background) {
      // A try that was never sent (429, deadline) keeps its due time and does not count.
      if (!unclearThisRun) return current(id, optedOut);
      const tries = w.background_tries + 1;
      if (tries < BACKGROUND_TRIES) {
        const wait = timing.backgroundWaitsMs[tries - 1]!;
        await save({ status: 'unknown', backgroundTries: tries, nextAttemptAt: new Date(now().getTime() + wait) });
        return current(id, optedOut);
      }
      // The final read-back, straight after the last retry.
      await save({ status: 'unknown', backgroundTries: tries });
      const rb = await readBack();
      if (rb.match) return confirm(rb.shipment!, 'readback');
      if (w.kind !== 'opt_out') return giveUp('retries_used_up');
      await save({ status: 'unknown', nextAttemptAt: nextFullHour() });
      return current(id, optedOut);
    }
    if (now().getTime() <= (ctx.once ? ctx.deadlineAt : readbackBy)) {
      const rb = await readBack();
      if (rb.match) return confirm(rb.shipment!, 'readback');
    }
    // Still unclear: the background retries take over, with the same key.
    await save({ status: 'unknown', nextAttemptAt: new Date(now().getTime() + BACKGROUND_FIRST_WAIT_MS) });
    return current(id, optedOut);
  }

  return { acceptYes, acceptFromPerson, settleByHand, runWrites, runWrite, sendOptOuts, retryDue };
}

export type WriteService = ReturnType<typeof createWriteService>;
