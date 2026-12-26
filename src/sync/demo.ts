// Starts a chat for the demo page (section 9.5). It asks the TMS for a new test NDR, up to 3 times. If the
// TMS cannot make one, the chat uses a saved open NDR of our own tenant instead: the backup.
// The TMS ignores the Idempotency-Key here, so a try whose answer was lost can leave an extra test NDR
// behind (docs/architecture.md, 26 December). It is never a booking: those go through src/write/ only.
import { istDate, now } from '../clock.ts';
import type { Db } from '../db/client.ts';
import * as q from '../db/queries.ts';
import { log } from '../log.ts';
import { type TmsClient, TmsError, type TmsTenant } from '../tms/client.ts';
import type { Ndr } from '../tms/schemas.ts';
import type { Sync } from './poll.ts';

const CREATE_TRIES = 3;
const TRY_AGAIN_MS = [500, 1000];
const BACKUP_FOR_MS = 5 * 60_000;
const BACKUPS_PER_DAY = 60;
const PARCELS_TRIED = 3;

export type DemoAsked = { reason_code: string; language: 'en' | 'hi' | 'ta' | null; customer_name: string };
// `backupCity` is set only when the chat uses a saved parcel: the example address depends on it.
export type DemoStarted = { conversationId: string; awb: string; backupCity?: string };

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

// A 5xx, a timeout or a network error. Anything else (400, 401, 403, 429) is an answer.
const isDown = (e: unknown): e is TmsError => e instanceof TmsError && e.kind === 'unavailable';

export function createDemoStarter(d: {
  db: Db;
  tms: Pick<TmsClient, 'createSandboxNdr'>;
  ownTenant: () => TmsTenant;
  ownTenantId: () => string;
  sync: Pick<Sync, 'startDemo' | 'startDemoOnSaved'>;
  pilotBrands: string[];
  deadlineMs: number;
}) {
  const failures = { day: '', count: 0, lastAt: null as number | null, last: null as string | null };
  let backupUntil = 0;

  function noteFailure(e: TmsError, attempt: number): void {
    const day = istDate();
    if (failures.day !== day) Object.assign(failures, { day, count: 0 });
    failures.count++;
    failures.lastAt = now().getTime();
    failures.last = [e.status, e.code ?? e.kind].filter(Boolean).join(' ');
    log.warn('demo_create_failed', { status: e.status, code: e.code ?? e.kind, count: attempt });
  }

  async function create(asked: DemoAsked, deadlineAt: number): Promise<Ndr> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await d.tms.createSandboxNdr(d.ownTenant(), asked, { priority: 3, deadlineAt });
      } catch (e) {
        if (e instanceof TmsError) noteFailure(e, attempt);
        if (!isDown(e) || attempt >= CREATE_TRIES) throw e;
        await sleep(TRY_AGAIN_MS[attempt - 1]!);
      }
    }
  }

  // Null when no saved parcel fits, or today's backups are used up.
  async function backup(asked: DemoAsked, deadlineAt: number): Promise<DemoStarted | null> {
    const tenantId = d.ownTenantId();
    for (let i = 0; i < PARCELS_TRIED; i++) {
      const parcel = await q.claimDemoNdr(d.db, {
        tenantId, brands: d.pilotBrands, reason: asked.reason_code, dayStart: new Date(`${istDate()}T00:00:00+05:30`), max: BACKUPS_PER_DAY,
      });
      if (!parcel) return null;
      let conversationId: string | null = null;
      try {
        conversationId = await d.sync.startDemoOnSaved(parcel, asked.language, { priority: 3, deadlineAt });
      } finally {
        if (!conversationId) await q.releaseDemoNdr(d.db, parcel.id);
      }
      if (conversationId) {
        log.warn('demo_backup_used', { awb: parcel.awb, conversation_id: conversationId });
        return { conversationId, awb: parcel.awb, backupCity: parcel.city };
      }
    }
    return null;
  }

  return {
    async start(asked: DemoAsked): Promise<DemoStarted> {
      const deadlineAt = now().getTime() + d.deadlineMs;
      const straightToBackup = now().getTime() < backupUntil;
      if (straightToBackup) {
        const started = await backup(asked, deadlineAt);
        if (started) return started;
      }
      let ndr: Ndr;
      try {
        ndr = await create(asked, deadlineAt);
      } catch (e) {
        if (!isDown(e)) throw e;
        backupUntil = now().getTime() + BACKUP_FOR_MS;
        const started = straightToBackup ? null : await backup(asked, deadlineAt);
        if (started) return started;
        throw e;
      }
      backupUntil = 0;
      return { conversationId: await d.sync.startDemo(ndr), awb: ndr.awb };
    },

    // For the Status page, from memory since the start.
    status() {
      const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());
      return {
        failures_today: failures.day === istDate() ? failures.count : 0,
        last_failure_at: iso(failures.lastAt), last_failure: failures.last,
        backup_until: iso(backupUntil > now().getTime() ? backupUntil : null), backup_max: BACKUPS_PER_DAY,
      };
    },
  };
}

export type DemoStarter = ReturnType<typeof createDemoStarter>;
