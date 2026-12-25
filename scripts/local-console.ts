// The whole app on this laptop with a fake TMS and chats in every state, to look at the console.
//
//   DATABASE_URL=postgresql://postgres@localhost:5433/console node scripts/local-console.ts
//
// It empties that database first, so it must be on this computer and be named "console". Needs `npm run build` once.
// The chats go through the real engine and write service; nothing leaves this computer, and every name,
// phone and address is made up. Sign in as admin@local.test or judge@local.test with the password below.
import { randomBytes } from 'node:crypto';
import { now } from '../src/clock.ts';
import { loadConfig } from '../src/config.ts';
import { connect } from '../src/db/client.ts';
import { migrate } from '../src/db/migrate.ts';
import * as q from '../src/db/queries.ts';
import { buildServer, createServices } from '../src/server.ts';
import { FakeTms } from '../tests/fake-tms.ts';
import { seedBrandsAndSettings, seedUsers } from './seed.ts';

const PASSWORD = 'local console only';
const KEY = 'local';
const PORT = Number(process.env.PORT ?? 8090);
const url = process.env.DATABASE_URL ?? '';
const target = URL.parse(url);
if (!['localhost', '127.0.0.1'].includes(target?.hostname ?? '') || target?.pathname !== '/console') {
  throw new Error('DATABASE_URL must be a database named "console" on this computer: it is emptied');
}

const key32 = () => randomBytes(32).toString('base64');
const config = loadConfig({
  NODE_ENV: 'development', PORT: String(PORT), PUBLIC_URL: `http://localhost:${PORT}`, DATABASE_URL: url,
  TMS_BASE_URL: 'https://tms.test', TMS_API_KEY: KEY, TMS_WEBHOOK_SECRET: 'w'.repeat(40),
  ENCRYPTION_KEY: key32(), PHONE_HASH_KEY: key32(), SESSION_SECRET: key32(),
  EVAL_HOOKS_ENABLED: 'true', SHARED_TEST_PHONES: '9000000000', LLM_MODEL: 'off', CHAT_DEADLINE_MS: '9000',
  DEMO_EMAIL: 'judge@local.test', DEMO_PASSWORD: PASSWORD, MAX_AUTO_OPEN: '20',
  GO_LIVE_AT: new Date(now().getTime() - 5 * 3600_000).toISOString(),
  // The fake TMS has no limit, and the first poll waits until the chats are there.
  TMS_WINDOW_MAX: '100000', TMS_POLL_SHARE: '1000', POLL_START_DELAY_S: '45',
});

const db = connect(url);
await db.unsafe('drop schema public cascade; create schema public');
await migrate(db);
await seedBrandsAndSettings(db, { pilotBrands: config.PILOT_BRANDS });
await seedUsers(db, [
  { email: 'admin@local.test', name: 'Meera Admin', password: PASSWORD, role: 'admin', phoneAccess: true },
  { email: 'asha@local.test', name: 'Asha', password: PASSWORD, role: 'agent', phoneAccess: true },
  { email: 'judge@local.test', name: 'Demo agent', password: PASSWORD, role: 'agent', phoneAccess: false },
]);
const [meera, asha, judge] = await Promise.all(['admin', 'asha', 'judge'].map(async (n) => (await q.opsUserByEmail(db, `${n}@local.test`))!));

const fake = new FakeTms();
fake.addTenant(KEY);
const services = createServices({ config, db, tmsFetch: fake.fetch, instanceId: 'local' });
const app = buildServer(services);
// What the fake TMS holds for one shipment, and the writes it got: only in this script, never in the app.
app.get('/local/tms/:awb', async (req) => {
  const { awb } = req.params as { awb: string };
  const ndr = (await fake.fetch(`https://tms.test/v1/ndr?awb=${awb}`, { headers: { authorization: `Bearer ${KEY}` } }).then((r) => r.json())) as { data: { customer: { phone: string } }[] };
  return { ...fake.shipment(KEY, awb), phone: ndr.data[0]?.customer.phone, writes: fake.requests.filter((r) => r.method === 'POST' && r.path.includes(`/${awb}/`)).map((r) => r.path.split('/').at(-1)) };
});
await services.ready();
const { engine } = services;
const [tenant] = await db<{ id: string }>`select id from tenants`;
// Only here: the chats are moved back in time, and the timeline is append-only.
await db.unsafe('alter table shipment_events disable trigger shipment_events_append_only');

const NAMES = ['Kavya Raman', 'Arjun Mehta', 'Sana Qureshi', 'Vikram Iyer', 'Priya Nair', 'Rohit Verma', 'Meenakshi Sundaram', 'Dev Kapoor', 'Fatima Shaikh', 'Lakshmi Narayanan', 'Imran Ali', 'Neha Joshi'];
const REMARK: Record<string, string> = {
  CUSTOMER_NOT_REACHABLE: 'Phone switched off, no answer at door', ADDRESS_ISSUE: 'House number missing, landmark needed', FUTURE_DELIVERY_REQUESTED: 'Customer asked to come later',
  COD_NOT_READY: 'Cash not ready', CUSTOMER_REFUSED: 'Refused at the door',
};
type Options = { reason?: string; language?: 'en' | 'hi' | 'ta' | null; brand?: string; city?: string; source?: 'live' | 'demo' | 'eval' };
let made = 0;

async function chat(minutesAgo: number, o: Options, talk: (c: Chat) => Promise<unknown>, phone?: string): Promise<Chat> {
  const n = made++;
  const reason = o.reason ?? 'CUSTOMER_NOT_REACHABLE';
  const { open: _open, ...ndr } = fake.addNdr(KEY, {
    name: NAMES[n % NAMES.length]!, reason, remark: REMARK[reason]!, language: o.language === undefined ? 'en' : o.language,
    brand: o.brand ?? ['boAt', 'Mamaearth', 'Wakefit'][n % 3]!, cod: 299 + n * 50, city: o.city ?? 'Mumbai', ...(phone ? { phone } : {}),
  });
  const ids = await services.hooks.ingest(tenant!.id, ndr as Parameters<typeof services.hooks.ingest>[1]);
  const { conversationId: id } = await engine.startConversation({ tenantId: tenant!.id, ...ids, source: o.source ?? 'live' });
  const c: Chat = {
    id,
    say: (text, ms = 9000) => engine.handleCustomerMessage(id, text, { deadlineAt: now().getTime() + ms }),
    timer: () => engine.onTimer(id, true),
  };
  await talk(c);
  const by = `${minutesAgo} minutes`;
  await db`update messages set created_at = created_at - ${by}::interval where conversation_id = ${id}`;
  await db`update shipment_events set created_at = created_at - ${by}::interval where shipment_id = ${ids.shipmentId}`;
  await db`update tms_writes set created_at = created_at - ${by}::interval, finished_at = finished_at - ${by}::interval where conversation_id = ${id}`;
  await db`update ndrs set attempted_at = ${now()}::timestamptz - ${by}::interval - interval '18 minutes' where shipment_id = ${ids.shipmentId}`;
  await db`update conversations set created_at = created_at - ${by}::interval, updated_at = updated_at - ${by}::interval, first_message_at = first_message_at - ${by}::interval,
    last_customer_at = last_customer_at - ${by}::interval, handed_off_at = handed_off_at - ${by}::interval, resolved_at = resolved_at - ${by}::interval where id = ${id}`;
  return c;
}
type Chat = { id: string; say: (text: string, ms?: number) => Promise<unknown>; timer: () => Promise<unknown> };

const silent = async (c: Chat) => {
  await c.timer();
  await c.timer();
};
const book = async (c: Chat, ms?: number) => {
  await c.say('Monday evening');
  await c.say('yes', ms);
};
const taken = (user: { id: string; role: 'admin' | 'agent' }, before?: (c: Chat) => Promise<unknown>) => async (c: Chat) => {
  await before?.(c);
  await engine.takeOver(c.id, { id: user.id, role: user.role });
};

// One at a time: a fault of the fake TMS is for the next write.
const named: Record<string, Chat> = {};
named.opening_sent = await chat(4, {}, async () => {});
named.reminded = await chat(25, { language: 'hi' }, (c) => c.timer());
named.collecting = await chat(9, { reason: 'ADDRESS_ISSUE' }, (c) => c.say('Flat 302, Shanti Apartments, Sector 21'));
named.confirming = await chat(12, { language: 'ta', city: 'Chennai' }, (c) => c.say('திங்கள் மாலை'));
named.offering_slot = await chat(18, { reason: 'COD_NOT_READY' }, async (c) => { await c.say('I will pay online'); await c.say('yes'); });
named.resolved = await chat(95, {}, async (c) => { fake.loseResponse(2, 'reattempt'); await book(c, 16_000); });
named.no_reply = await chat(310, { language: 'hi' }, silent);
named.customer_asked = await chat(47, {}, (c) => c.say('I want to talk to a person. Call me on 9812345678'));
named.change = await chat(140, {}, async (c) => {
  await book(c);
  await q.saveSetting(db, 'tms_change_policy', { second_reattempt: 'human' });
  await c.say('make it Saturday evening');
  await c.say('yes');
  await q.saveSetting(db, 'tms_change_policy', { second_reattempt: 'auto' });
});
named.write_failed = await chat(66, {}, async (c) => { fake.failBefore(1, 'reattempt'); fake.reject('reattempt', 'BAD_DATE'); await book(c, 16_000); });
named.write_failed_2 = await chat(20, { reason: 'FUTURE_DELIVERY_REQUESTED' }, async (c) => { fake.failBefore(1, 'reattempt'); fake.reject('reattempt', 'BAD_DATE'); await book(c, 16_000); });
named.refused = await chat(41, {}, async (c) => { fake.reject('reattempt', 'BAD_DATE'); await book(c); });
named.closed_abuse = await chat(500, {}, (c) => c.say('you are a bloody idiot'));
named.closed_ops = await chat(700, {}, async (c) => { await silent(c); await engine.closeByOps(c.id, { id: asha!.id, role: 'agent' }, 'Reached by phone, wants no change'); });
named.opted_out = await chat(33, {}, (c) => c.say('STOP'));
named.held_by_asha = await chat(22, { reason: 'CUSTOMER_REFUSED' }, taken(asha!, (c) => c.say('I want to talk to a person')));
named.held_by_judge = await chat(15, { reason: 'ADDRESS_ISSUE' }, taken(judge!, (c) => c.say('I want to talk to a person <script>alert(1)</script>')));
named.held_by_admin = await chat(8, { reason: 'ADDRESS_ISSUE', language: 'hi' }, taken(meera!, (c) => c.say('किसी इंसान से बात करनी है')));
named.held_booked = await chat(130, {}, taken(meera!, (c) => book(c)));
for (const [i, reason] of ['CUSTOMER_NOT_REACHABLE', 'ADDRESS_ISSUE', 'FUTURE_DELIVERY_REQUESTED', 'COD_NOT_READY', 'CUSTOMER_REFUSED'].entries()) {
  for (let n = 0; n < 8; n++) {
    const o: Options = { reason, language: ([null, 'en', 'hi', 'ta'] as const)[n % 4]!, source: (['live', 'live', 'demo', 'eval'] as const)[n % 4]! };
    await chat(60 * (i + 1) + n * 37, o, n % 3 === 0 ? (c) => book(c) : n % 3 === 1 ? async () => {} : async (c) => c.say('kal'));
  }
}
// Last, because their writes stay open: the TMS answers 500 to every re-attempt from here on.
fake.failBefore(100_000, 'reattempt');
named.write_pending = await chat(3, {}, async (c) => { await c.say('Monday evening'); await c.say('yes', 6500); });
named.held_write_running = await chat(6, {}, taken(meera!, async (c) => { await c.say('Monday morning'); await c.say('yes', 6500); }));
// Failed deliveries nobody was contacted about: another brand, the open-chat limit, and a customer who said STOP.
const stopPhone = '9000077777';
await chat(400, {}, async (c) => { await c.say('STOP'); }, stopPhone);
for (let n = 0; n < 60; n++) {
  const reasons = Object.keys(REMARK);
  const reason = reasons[n % reasons.length]!;
  const { open: _open, ...ndr } = fake.addNdr(KEY, {
    name: NAMES[(n * 5) % NAMES.length]!, reason, remark: REMARK[reason]!, brand: n % 4 === 1 ? 'boAt' : ['Zen Home', 'Lenskart Demo'][n % 2]!, ...(n % 15 === 2 ? { phone: stopPhone } : {}),
  });
  const ids = await services.hooks.ingest(tenant!.id, ndr as Parameters<typeof services.hooks.ingest>[1]);
  await db`update ndrs set first_import = true, attempted_at = ${now()}::timestamptz - ${`${40 + n * 47} minutes`}::interval where id = ${ids.ndrId}`;
}
// LLM_MODEL is off here, so a few cost rows are made up for the metrics page.
await db`insert into llm_calls (conversation_id, message_id, provider, model, prompt_version, cost_inr, latency_ms, result)
  select conversation_id, id, 'fake', 'made-up', 'v1', 0.012, 900, 'ok' from messages where sender = 'customer' and id % 3 = 0`;
// `writing` lasts only as long as one request, so it is set by hand.
named.writing = await chat(1, {}, (c) => c.say('Monday morning'));
await db`update conversations set state = 'writing' where id = ${named.writing.id}`;

await app.listen({ host: '127.0.0.1', port: PORT });
process.stdout.write(`LOCAL_CONSOLE ${JSON.stringify({ url: `http://localhost:${PORT}/ops`, password: PASSWORD, chats: Object.fromEntries(Object.entries(named).map(([k, c]) => [k, c.id])) })}\n`);
