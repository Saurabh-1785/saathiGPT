// The whole app as server.ts builds it, over PGlite and the fake TMS, with signed-in console users.
import { now, runClockFrom, useRealClock } from '../src/clock.ts';
import { loadConfig } from '../src/config.ts';
import type { Db } from '../src/db/client.ts';
import * as q from '../src/db/queries.ts';
import { buildServer, createServices } from '../src/server.ts';
import { createSessions } from '../src/session.ts';
import { FakeTms } from './fake-tms.ts';
import { testDb } from './pglite.ts';

const KEY = 'tms_own_key';
const key32 = (n: number) => Buffer.alloc(32, n).toString('base64');
export const ENV: Record<string, string> = {
  NODE_ENV: 'test', PUBLIC_URL: 'http://localhost:8080', DATABASE_URL: 'postgresql://test:test@localhost:5432/test',
  TMS_BASE_URL: 'https://tms.test', TMS_API_KEY: KEY, TMS_WEBHOOK_SECRET: 'w'.repeat(40),
  ENCRYPTION_KEY: key32(1), PHONE_HASH_KEY: key32(2), SESSION_SECRET: key32(3),
  EVAL_HOOKS_ENABLED: 'true', SHARED_TEST_PHONES: '9876500000', LLM_MODEL: 'off', SYNC_ENABLED: 'false',
};
export type Who = { cookie: string; id: string };

export async function makeOpsApp(o: { now?: string; env?: Record<string, string> } = {}) {
  runClockFrom(o.now ?? '2026-12-23T10:00:00+05:30'); // Wednesday
  const db = await testDb();
  const fake = new FakeTms();
  fake.addTenant(KEY);
  const count = { queries: 0 };
  const tag = (strings: TemplateStringsArray, ...values: any[]) => {
    count.queries++;
    return db(strings, ...values);
  };
  const query = (text: string, values: any[]) => {
    count.queries++;
    return db.query(text, values);
  };
  const counted = Object.assign(tag, { query, begin: db.begin, unsafe: db.unsafe, end: db.end }) as Db;
  const services = createServices({ config: loadConfig({ ...ENV, ...o.env }), db: counted, tmsFetch: fake.fetch, instanceId: 'ops' });
  const app = buildServer(services);
  await services.demo.ready();
  const [tenant] = await db<{ id: string }>`select id from tenants`;
  const tenantId = tenant!.id;

  async function user(name: string, role: 'admin' | 'agent' = 'agent'): Promise<Who> {
    const id = await q.saveOpsUser(db, { email: `${name.toLowerCase()}@x.test`, name, passwordHash: 'x', role, phoneAccess: true });
    return { id, cookie: `ops_session=${createSessions(ENV.SESSION_SECRET!).sign({ id, role })}` };
  }
  async function call(who: Who | null, method: 'GET' | 'POST', url: string, payload?: object) {
    const headers = { 'x-requested-with': 'ops', ...(who ? { cookie: who.cookie } : {}) };
    const res = await app.inject({ method, url: `/api/ops${url}`, headers, ...(payload ? { payload } : {}) });
    return { status: res.statusCode, body: res.json() as any, text: res.body };
  }

  // A chat made as the sync makes it: an NDR in the fake TMS, saved, then the first message.
  async function chat(c: { name?: string; brand?: string; source?: 'live' | 'eval' | 'demo'; phone?: string } = {}) {
    const { open: _open, ...record } = fake.addNdr(KEY, { name: c.name ?? 'Kavya Ram', language: 'en', ...(c.brand ? { brand: c.brand } : {}), ...(c.phone ? { phone: c.phone } : {}) });
    const ids = await services.hooks.ingest(tenantId, record as any);
    const { conversationId: id } = await services.engine.startConversation({ tenantId, ...ids, source: c.source ?? 'live' });
    return {
      id, awb: record.awb, shipmentId: ids.shipmentId,
      say: (text: string) => services.engine.handleCustomerMessage(id, text, { deadlineAt: now().getTime() + 20_000 }),
      tms: () => fake.shipment(KEY, record.awb)!,
      row: async () => (await db<Record<string, any>>`select state, mode, outcome, first_message_at from conversations where id = ${id}`)[0]!,
    };
  }

  return {
    db, fake, app, services, tenantId, count, user, call, chat,
    end: async () => {
      services.stop();
      await app.close();
      useRealClock();
    },
  };
}
