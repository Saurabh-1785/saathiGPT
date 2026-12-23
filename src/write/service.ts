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
import { now } from '../clock.ts';
import type { Db } from '../db/client.ts';
import * as q from '../db/queries.ts';
import { log } from '../log.ts';
import type { TmsClient, TmsTenant } from '../tms/client.ts';
import type { Priority } from '../tms/limiter.ts';
import { compareWithTms } from '../tms/readback.ts';
import type { Shipment } from '../tms/schemas.ts';
import { createLocks, type Lease } from './lock.ts';
import { type ChangePolicy, decideAll, DEFAULT_POLICY } from './policy.ts';

export type Timing = {
  retryWaitsMs: number[];
  // A read-back starts with at least this much time left before the deadline.
  readbackReserveMs: number;
  leaseRetryMs: number;
  callTimeoutMs: number;
};

export const DEFAULT_TIMING: Timing = {
  retryWaitsMs: [500, 1000, 2000, 4000],
  readbackReserveMs: 6000,
  leaseRetryMs: 250,
  callTimeoutMs: 5000,
};

// First background retry after the request gave up (section 5.4). The scheduler does the rest.
export const BACKGROUND_FIRST_WAIT_MS = 30_000;

export type RunContext = { deadlineAt: number; priority: Priority };
// `code` is the TMS error code of the last try, such as BAD_DATE, when there was one.
export type RunResult = { id: string; kind: q.WriteKind; status: string; optedOut: boolean; code?: string };
export type AcceptResult =
  | { verdict: 'go'; writes: q.WriteRow[]; repeat: string[] }
  | { verdict: 'human'; reason: 'write_in_progress' | 'needs_human' | 'policy' }
  | { verdict: 'already_answered' };

const FINAL = new Set(['confirmed', 'rejected', 'cancelled', 'needs_human']);
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const jitter = (ms: number) => Math.round(ms * (0.7 + Math.random() * 0.6));

export function createWriteService(deps: {
  db: Db;
  tms: TmsClient;
  tenantFor: (tenantId: string) => Promise<TmsTenant>;
  instanceId: string;
  timing?: Partial<Timing>;
}) {
  const { db, tms } = deps;
  const timing: Timing = { ...DEFAULT_TIMING, ...deps.timing };
  const locks = createLocks(db, deps.instanceId, timing.leaseRetryMs);

  async function current(id: string, optedOut = false): Promise<RunResult> {
    const w = (await q.getWrite(db, id))!;
    return { id, kind: w.kind, status: w.status, optedOut, ...(w.last_error ? { code: w.last_error } : {}) };
  }

  // Section 4.7, plus the rules of section 5.6, in one transaction.
  async function acceptYes(a: { conversationId: string; proposalId: string; messageId: string }): Promise<AcceptResult> {
    return db.begin(async (tx) => {
      const conv = await q.lockConversation(tx, a.conversationId);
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
    if (w.kind === 'opt_out') return sendLoop(id, tenant, ctx, null);
    return locks.withLease(w.shipment_id, ctx.deadlineAt, (lease) => (lease ? sendLoop(id, tenant, ctx, lease) : current(id)));
  }

  async function sendLoop(id: string, tenant: TmsTenant, ctx: RunContext, lease: Lease | null): Promise<RunResult> {
    const w = (await q.getWrite(db, id))!;
    if (FINAL.has(w.status)) return current(id);

    const readbackBy = ctx.deadlineAt - timing.readbackReserveMs;
    const sendBy = readbackBy - timing.callTimeoutMs;
    let unclear = w.status === 'unknown';
    let optedOut = false;
    let attempts = w.attempts;
    let lastProblem: string | null = null;

    const event = (type: string, actor: 'agent' | 'tms' | 'worker', data: Record<string, unknown>) =>
      q.insertEvent(db, {
        tenantId: w.tenant_id, shipmentId: w.shipment_id, conversationId: w.conversation_id, writeId: id,
        type, actor, data: { write_id: id, kind: w.kind, ...data },
      });
    const save = (r: Omit<Parameters<typeof q.saveWriteResult>[1], 'writeId' | 'lease'>) =>
      q.saveWriteResult(db, { writeId: id, lease: lease && { holder: lease.holder, fence: lease.fence }, ...r });
    const beforeSend = async () => {
      if (lease && !(await locks.renew(lease))) return false;
      await q.markWriteSending(db, id, lease?.fence ?? null);
      attempts++;
      await event(attempts === 1 ? 'tms_write_started' : 'tms_write_retry', 'agent', { try: attempts, reason: lastProblem });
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
        await event('tms_readback', 'worker', { result });
        return { match: result === 'match', shipment };
      } catch {
        await event('tms_readback', 'worker', { result: 'cannot_tell' });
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

    tries: for (let tryNo = 0; tryNo <= timing.retryWaitsMs.length; tryNo++) {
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
          lastProblem = `409 ${res.code}`;
          await save({ status: 'unknown', lastHttp: res.status, lastError: res.code });
          continue;

        case 'unclear':
          unclear = true;
          lastProblem = res.status ? `${res.status} ${res.error}` : res.error;
          await save({ status: 'unknown', lastHttp: res.status ?? null, lastError: res.error });
          continue;

        case 'not_sent':
          if (res.reason === 'lease_lost') return current(id, optedOut);
          if (res.reason === 'deadline') break tries;
          // 429 or refused: the TMS did not act on it, so this try does not count.
          attempts--;
          lastProblem = res.reason;
          await save({
            status: unclear ? 'unknown' : 'queued',
            undoAttempt: true,
            nextAttemptAt: new Date(now().getTime() + (res.retryAfterMs ?? 0)),
          });
          continue;

        case 'key_rejected':
          await save({ status: unclear ? 'unknown' : 'queued', undoAttempt: true, lastHttp: res.status, lastError: 'key_rejected' });
          await q.setTenantKeyStatus(db, w.tenant_id, 'rejected');
          log.error('tms_key_rejected', { status: res.status });
          return current(id, optedOut);
      }
    }

    if (!unclear) return current(id, optedOut);
    if (now().getTime() <= readbackBy) {
      const rb = await readBack();
      if (rb.match) return confirm(rb.shipment!, 'readback');
    }
    // Still unclear: the background retries take over, with the same key.
    await save({ status: 'unknown', nextAttemptAt: new Date(now().getTime() + BACKGROUND_FIRST_WAIT_MS) });
    return current(id, optedOut);
  }

  return { acceptYes, runWrites, runWrite };
}

export type WriteService = ReturnType<typeof createWriteService>;
