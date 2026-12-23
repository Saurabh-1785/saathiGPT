// A whole app in one test: PGlite, the fake TMS, the write service and the engine, with no LLM.
// Used by the flow tests and by eval/run.ts.
import { now, runClockFrom, useRealClock } from '../src/clock.ts';
import { createEngine } from '../src/chat/engine.ts';
import { createPhoneHasher } from '../src/crypto.ts';
import type { Db } from '../src/db/client.ts';
import * as q from '../src/db/queries.ts';
import type { LlmReader } from '../src/read/reader.ts';
import { DEFAULT_CLOSES } from '../src/rules/dates.ts';
import { ingestNdr } from '../src/sync/ingest.ts';
import { createTmsClient, type TmsTenant } from '../src/tms/client.ts';
import { Limiter } from '../src/tms/limiter.ts';
import { createWriteService } from '../src/write/service.ts';
import { FakeTms } from './fake-tms.ts';
import { testDb } from './pglite.ts';

export const KEY = 'tms_world_key';
const FAST = { retryWaitsMs: [20, 40, 80, 160], readbackReserveMs: 300, leaseRetryMs: 20, callTimeoutMs: 300 };

export type ChatOptions = Parameters<FakeTms['addNdr']>[1];

export async function makeWorld(opts: { now?: string; llm?: LlmReader | null } = {}) {
  runClockFrom(opts.now ?? '2026-12-23T10:00:00+05:30');
  const db: Db = await testDb();
  const fake = new FakeTms();
  fake.addTenant(KEY);
  const tenantId = await q.insertTenant(db, { kind: 'own', name: 'world', apiKeyHash: 'h', apiKeyEnc: 'e' });
  const tenant: TmsTenant = { apiKey: KEY, limiter: new Limiter({ max: 28, windowMs: 61_000, pollShare: 14 }) };
  const tenantFor = async () => tenant;
  const tms = createTmsClient({ baseUrl: fake.baseUrl, timeoutMs: 300, fetch: fake.fetch });
  const writes = createWriteService({ db, tms, tenantFor, instanceId: 'world', timing: FAST });
  const engine = createEngine({ db, tms, tenantFor, writes, llm: opts.llm ?? null, closes: DEFAULT_CLOSES });
  const hashPhone = createPhoneHasher(Buffer.alloc(32, 1).toString('base64'), []);

  // `allowedActions` sets the brand's actions before the chat starts (section 8.11).
  async function chat(o: ChatOptions = {}, deadlineMs = 5000, allowedActions?: string[]) {
    const ndr = fake.addNdr(KEY, { brand: 'boAt', ...o });
    const record = (await tms.findNdr(tenant, ndr.awb, { priority: 2 }))!;
    const ids = await ingestNdr(db, { hashPhone, pilotBrands: ['boAt'] }, tenantId, record, 'eval');
    if (allowedActions) {
      await db`update brands set allowed_actions = string_to_array(${allowedActions.join(',')}, ',') where name = ${record.brand}`;
    }
    const start = await engine.startConversation({ tenantId, ...ids, source: 'eval' });
    const conversationId = start.conversationId;
    return {
      awb: ndr.awb,
      shipmentId: ids.shipmentId,
      conversationId,
      opening: start.messages,
      say: async (text: string) =>
        (await engine.handleCustomerMessage(conversationId, text, { deadlineAt: now().getTime() + deadlineMs })).messages,
      conv: async () =>
        (await db<{ state: string; mode: string; pending_field: string | null; outcome: string | null; handoff_reason: string | null; close_reason: string | null; unclear_count: number }>`
          select state, mode, pending_field, outcome, handoff_reason, close_reason, unclear_count::int as unclear_count
          from conversations where id = ${conversationId}`)[0]!,
      proposal: async () => q.openProposal(db, conversationId),
      tms: () => fake.shipment(KEY, ndr.awb)!,
    };
  }

  return {
    db, fake, engine, tenantId, chat,
    end: async () => {
      await db.end();
      useRealClock();
    },
  };
}
