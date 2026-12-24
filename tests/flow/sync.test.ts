// Section 3.1: the first import, the 10-minute poll, the 6-hour full read and the webhook hint.
// R14, R15, R23 and R24 from section 15.4. PGlite, the fake TMS and the real engine.
// The checks look at the fake TMS request log and the database, not only at return values.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { now } from '../../src/clock.ts';
import { createPhoneHasher } from '../../src/crypto.ts';
import type { Db } from '../../src/db/client.ts';
import { ingestNdr } from '../../src/sync/ingest.ts';
import { createSync } from '../../src/sync/poll.ts';
import { createTmsClient, type TmsTenant } from '../../src/tms/client.ts';
import { Limiter } from '../../src/tms/limiter.ts';
import type { Ndr } from '../../src/tms/schemas.ts';
import { jump, KEY, makeWorld } from '../world.ts';

let w: Awaited<ReturnType<typeof makeWorld>>;

beforeEach(async () => {
  w = await makeWorld();
});
afterEach(async () => {
  await w.end();
});

const MIN = 60_000;
const hashPhone = createPhoneHasher(Buffer.alloc(32, 1).toString('base64'), []);

// A Db that counts every query and transaction.
function counting(db: Db) {
  let n = 0;
  const tag = ((strings: TemplateStringsArray, ...values: Parameters<Db>[1][]) => {
    n++;
    return db(strings, ...values);
  }) as Db;
  const counted = Object.assign(tag, {
    begin: <T>(fn: (tx: Db) => Promise<T>) => {
      n++;
      return db.begin(fn);
    },
    unsafe: db.unsafe,
    end: db.end,
  });
  return { db: counted, count: () => n };
}

// Timers the test fires by hand: the last one set is kept.
function handTimers() {
  const t = {
    fn: null as (() => void) | null,
    ms: null as number | null,
    set: (fn: () => void, ms: number) => {
      t.fn = fn;
      t.ms = ms;
      return 1;
    },
    clear: () => {
      t.fn = null;
      t.ms = null;
    },
  };
  return t;
}

type Ingest = (tenantId: string, ndr: Ndr, source: 'poll' | 'webhook' | 'demo', firstImport?: boolean) => ReturnType<typeof ingestNdr>;
type Starts = Pick<typeof w.engine, 'startConversation'>;

// One app's sync, as a new process would build it: it knows only what is in the database.
async function makeSync(o: { maxAutoOpen?: number; ingest?: (real: Ingest) => Ingest; db?: Db; timers?: ReturnType<typeof handTimers>; engine?: Starts } = {}) {
  const db = o.db ?? w.db;
  const tms = createTmsClient({ baseUrl: w.fake.baseUrl, timeoutMs: 300, fetch: w.fake.fetch });
  const tenant: TmsTenant = { apiKey: KEY, limiter: new Limiter({ max: 10_000, windowMs: 61_000, pollShare: 10_000 }) };
  const real: Ingest = (tenantId, ndr, source, firstImport) =>
    ingestNdr(db, { hashPhone, encrypt: (text) => `enc:${text}`, pilotBrands: ['boAt', 'Wakefit'] }, tenantId, ndr, source, firstImport);
  const sync = createSync({
    db, tms, ingest: o.ingest ? o.ingest(real) : real, engine: o.engine ?? w.engine,
    maxAutoOpen: o.maxAutoOpen ?? 60, intervalMs: 10 * MIN, startDelayMs: 90_000,
    ...(o.timers ? { timers: o.timers } : {}),
  });
  await sync.load({ tenantId: w.tenantId, tenant });
  return sync;
}

const addMany = (n: number, o: Parameters<typeof w.fake.addNdr>[1] = {}) => Array.from({ length: n }, () => w.fake.addNdr(KEY, o));
const listCalls = () => w.fake.requests.filter((r) => r.path.startsWith('/v1/ndr?status=open'));
const pagesRead = (from = 0) => listCalls().slice(from).map((r) => Number(new URL(`https://x${r.path}`).searchParams.get('page')));
const savedNdrIds = async () =>
  (await w.db<{ ndr_id: string }>`select ndr_id from ndrs order by first_seen_at, ndr_id`).map((r) => r.ndr_id);
const ndrCount = async () => Number((await w.db<{ n: number }>`select count(*)::int as n from ndrs`)[0]!.n);
const chatsFor = async (awb: string) =>
  w.db<{ id: string; source: string; state: string }>`
    select c.id, c.source, c.state from conversations c join shipments s on s.id = c.shipment_id where s.awb = ${awb}`;
const openingOf = async (conversationId: string) =>
  (await w.db<{ body: string }>`select body from messages where conversation_id = ${conversationId} and sender = 'agent' order by seq`).map((r) => r.body);
const syncRow = async () =>
  (await w.db<{ import_done: boolean; next_page: number }>`select import_done, next_page from sync_state where tenant_id = ${w.tenantId}`)[0];

describe('first import (section 3.1)', () => {
  it('saves every open NDR once, page by page, and then marks the import done', async () => {
    const ndrs = addMany(130, { brand: 'Zen Home' });
    const sync = await makeSync();
    await sync.firstImport();

    expect(pagesRead()).toEqual([1, 2, 3]);
    expect(await savedNdrIds()).toEqual(ndrs.map((n) => n.ndr_id));
    expect(await syncRow()).toMatchObject({ import_done: true });
    // A brand outside PILOT_BRANDS is saved, never contacted.
    expect(Number((await w.db<{ n: number }>`select count(*)::int as n from conversations`)[0]!.n)).toBe(0);
  });

  it('R14: the import stops after page 17 and continues at page 18; 2,000 NDRs, no duplicates', async () => {
    const ndrs = addMany(2000, { brand: 'Zen Home' });
    const firstOfPage18 = ndrs[17 * 50]!.ndr_id;
    const crashing = await makeSync({
      ingest: (real) => async (tenantId, ndr, source, firstImport) => {
        if (ndr.ndr_id === firstOfPage18) throw new Error('the app stopped');
        return real(tenantId, ndr, source, firstImport);
      },
    });
    await expect(crashing.firstImport()).rejects.toThrow('the app stopped');
    expect(await ndrCount()).toBe(17 * 50);
    expect(await syncRow()).toMatchObject({ import_done: false, next_page: 18 });

    const before = listCalls().length;
    const restarted = await makeSync();
    await restarted.firstImport();

    expect(pagesRead(before)[0]).toBe(18);
    expect(pagesRead(before)).not.toContain(17);
    expect(await ndrCount()).toBe(2000);
    expect(new Set(await savedNdrIds()).size).toBe(2000);
    expect(await syncRow()).toMatchObject({ import_done: true });
  }, 120_000);

  it('MAX_AUTO_OPEN limits the first import: 65 pilot NDRs open 60 chats', async () => {
    addMany(65, { brand: 'boAt' });
    const sync = await makeSync({ maxAutoOpen: 60 });
    await sync.firstImport();
    expect(Number((await w.db<{ n: number }>`select count(*)::int as n from conversations where source = 'live'`)[0]!.n)).toBe(60);
    expect(await ndrCount()).toBe(65);
  });

  it('R24: 60 chats from the first import are open, and a new Wakefit NDR arrives: the new customer gets the opening message', async () => {
    addMany(65, { brand: 'boAt' });
    const sync = await makeSync({ maxAutoOpen: 60 });
    await sync.firstImport();

    const fresh = w.fake.addNdr(KEY, { brand: 'Wakefit', language: 'en' });
    await sync.poll();

    const [chat] = await chatsFor(fresh.awb);
    expect(chat).toMatchObject({ source: 'live', state: 'opening_sent' });
    const opening = await openingOf(chat!.id);
    expect(opening).toHaveLength(1);
    expect(opening[0]).toContain('Wakefit');
  });
});

describe('the 10-minute poll (section 3.1)', () => {
  it('reads from the last page backwards, stops at a page it fully knows, and saves the oldest new NDR first', async () => {
    addMany(150, { brand: 'Zen Home' });
    const sync = await makeSync();
    await sync.firstImport();

    const fresh = addMany(60, { brand: 'Zen Home' });
    const order: string[] = [];
    const watched = await makeSync({
      ingest: (real) => async (tenantId, ndr, source, firstImport) => {
        order.push(ndr.ndr_id);
        return real(tenantId, ndr, source, firstImport);
      },
    });
    const before = listCalls().length;
    await watched.poll();

    // 210 open NDRs are pages 1 to 5. Page 3 is the last page it knew, 5 and 4 hold the new ones,
    // and page 3 is fully known, so the poll stops there and never reads pages 1 and 2.
    const pages = pagesRead(before);
    expect(pages.slice(-3)).toEqual([5, 4, 3]);
    expect(pages).not.toContain(1);
    expect(pages).not.toContain(2);
    expect(order).toEqual(fresh.map((n) => n.ndr_id));
    expect(await ndrCount()).toBe(210);
  });

  it('a poll that finds nothing new makes no database query', async () => {
    addMany(120, { brand: 'Zen Home' });
    const counted = counting(w.db);
    const sync = await makeSync({ db: counted.db });
    await sync.firstImport();
    await sync.poll();

    const queries = counted.count();
    const calls = listCalls().length;
    await sync.poll();
    await sync.poll();
    expect(listCalls().length).toBeGreaterThan(calls);
    expect(counted.count()).toBe(queries);
  });

  it('R23: the app stops while it saves the NDRs of a poll; the next poll finds every missing NDR', async () => {
    addMany(150, { brand: 'Zen Home' });
    await (await makeSync()).firstImport();

    const fresh = addMany(60, { brand: 'Zen Home' });
    let saved = 0;
    const crashing = await makeSync({
      ingest: (real) => async (tenantId, ndr, source, firstImport) => {
        if (saved === 30) throw new Error('the app stopped');
        saved++;
        return real(tenantId, ndr, source, firstImport);
      },
    });
    await expect(crashing.poll()).rejects.toThrow('the app stopped');
    // The 30 saved are the oldest 30 new ones.
    expect((await savedNdrIds()).slice(150)).toEqual(fresh.slice(0, 30).map((n) => n.ndr_id));

    const restarted = await makeSync();
    await restarted.poll();
    expect(await savedNdrIds()).toEqual([...(await savedNdrIds()).slice(0, 150), ...fresh.map((n) => n.ndr_id)]);
    expect(await ndrCount()).toBe(210);
  });

  it('a new NDR after the import is contacted with no limit; a new NDR of a non-pilot brand is not', async () => {
    addMany(3, { brand: 'boAt' });
    const sync = await makeSync({ maxAutoOpen: 1 });
    await sync.firstImport();
    const pilot = addMany(3, { brand: 'Wakefit' });
    const other = w.fake.addNdr(KEY, { brand: 'Zen Home' });
    await sync.poll();

    for (const n of pilot) expect(await chatsFor(n.awb)).toHaveLength(1);
    expect(await chatsFor(other.awb)).toHaveLength(0);
    expect(await ndrCount()).toBe(7);
  });

  it('a customer who opted out is not contacted again by a new NDR', async () => {
    const first = w.fake.addNdr(KEY, { brand: 'boAt', phone: '9811100000' });
    const sync = await makeSync();
    await sync.firstImport();
    const [chat] = await chatsFor(first.awb);
    await w.engine.handleCustomerMessage(chat!.id, 'STOP', { deadlineAt: now().getTime() + 5000 });

    const second = w.fake.addNdr(KEY, { brand: 'boAt', phone: '9811100000' });
    await sync.poll();
    expect(await chatsFor(second.awb)).toHaveLength(0);
  });
});

describe('timers', () => {
  it('waits POLL_START_DELAY_S, imports, polls every 10 minutes, and reads every page every 6 hours', async () => {
    addMany(120, { brand: 'Zen Home' });
    const timers = handTimers();
    const sync = await makeSync({ timers });
    sync.start();
    expect(timers.ms).toBe(90_000);
    expect(listCalls()).toHaveLength(0);

    const fire = async () => {
      const fn = timers.fn!;
      timers.fn = null;
      fn();
      await sync.whenIdle();
    };
    await fire();
    expect(pagesRead()).toEqual([1, 2, 3]);
    expect(timers.ms).toBe(10 * MIN);

    const before = listCalls().length;
    await fire();
    expect(pagesRead(before)).toEqual([3]);

    // Six hours later the next tick reads every page from the first.
    jump(6 * 60 * MIN);
    const sixHours = listCalls().length;
    await fire();
    expect(pagesRead(sixHours)).toEqual([1, 2, 3]);
    sync.stop();
    expect(timers.fn).toBeNull();
  });
});

describe('webhook hint (section 9.3)', () => {
  it('an AWB in the hint only triggers a fetch; the record saved is the TMS record, not the hint', async () => {
    const sync = await makeSync();
    await sync.firstImport();
    const ndr = w.fake.addNdr(KEY, { brand: 'Wakefit', name: 'Real Name' });

    await sync.hint({ event: 'ndr.created', data: { awb: ndr.awb, customer: { name: 'Hint Name' }, brand: 'boAt', reason_code: 'CUSTOMER_REFUSED' } });
    await sync.whenIdle();

    expect(w.fake.requests.filter((r) => r.path === `/v1/ndr?awb=${ndr.awb}`)).toHaveLength(1);
    const [s] = await w.db<{ customer_name: string; brand_key: string }>`select customer_name, brand_key from shipments where awb = ${ndr.awb}`;
    expect(s).toEqual({ customer_name: 'Real Name', brand_key: 'wakefit' });
    const [n] = await w.db<{ reason_code: string; source: string }>`select reason_code, source from ndrs where ndr_id = ${ndr.ndr_id}`;
    expect(n).toEqual({ reason_code: 'CUSTOMER_NOT_REACHABLE', source: 'webhook' });
    expect(await chatsFor(ndr.awb)).toHaveLength(1);
  });

  it('finds the AWB in awb, data.awb or ndr.awb, and ignores anything that is not an AWB', async () => {
    const sync = await makeSync();
    await sync.firstImport();
    const a = w.fake.addNdr(KEY, { brand: 'Wakefit' });
    const b = w.fake.addNdr(KEY, { brand: 'Wakefit' });
    const c = w.fake.addNdr(KEY, { brand: 'Wakefit' });
    await sync.hint({ awb: a.awb });
    await sync.hint({ ndr: { awb: b.awb } });
    await sync.hint({ data: { awb: c.awb } });
    await sync.whenIdle();
    for (const n of [a, b, c]) expect(await chatsFor(n.awb)).toHaveLength(1);

    const before = w.fake.requests.length;
    await sync.hint({ awb: { $ne: null } });
    await sync.hint({ awb: '../../v1/shipments/x' });
    await sync.whenIdle();
    expect(w.fake.requests.slice(before).every((r) => r.path.startsWith('/v1/ndr?status=open'))).toBe(true);
  });

  it('a hint with no AWB runs a poll, at most once every 2 minutes', async () => {
    const sync = await makeSync();
    await sync.firstImport();
    const ndr = w.fake.addNdr(KEY, { brand: 'Wakefit' });

    const before = listCalls().length;
    await sync.hint({ event: 'ndr.created' });
    await sync.whenIdle();
    expect(await chatsFor(ndr.awb)).toHaveLength(1);
    const afterFirst = listCalls().length;
    expect(afterFirst).toBeGreaterThan(before);

    await sync.hint({});
    await sync.whenIdle();
    expect(listCalls().length).toBe(afterFirst);

    jump(2 * MIN + 1000);
    await sync.hint({});
    await sync.whenIdle();
    expect(listCalls().length).toBeGreaterThan(afterFirst);
  });

  it('R15: the webhook and the poll bring the same NDR at the same time: one conversation', async () => {
    const sync = await makeSync();
    await sync.firstImport();
    const ndr = w.fake.addNdr(KEY, { brand: 'Wakefit' });

    await Promise.all([sync.hint({ awb: ndr.awb }), sync.poll()]);
    await sync.whenIdle();
    expect(await chatsFor(ndr.awb)).toHaveLength(1);
    expect(Number((await w.db<{ n: number }>`select count(*)::int as n from ndrs where ndr_id = ${ndr.ndr_id}`)[0]!.n)).toBe(1);
  });
});

// The app stops after an NDR is saved and before its first message: startConversation throws once.
function stopsOnStart(n: number): Starts {
  let calls = 0;
  return {
    startConversation: async (o) => {
      if (++calls === n) throw new Error('the app stopped');
      return w.engine.startConversation(o);
    },
  };
}

// Fires the start timer and waits for its work.
async function firstTick(sync: Awaited<ReturnType<typeof makeSync>>, timers: ReturnType<typeof handTimers>) {
  sync.start();
  const fn = timers.fn!;
  timers.fn = null;
  fn();
  await sync.whenIdle();
  sync.stop();
}

const liveChats = async () =>
  Number((await w.db<{ n: number }>`select count(*)::int as n from conversations where source = 'live'`)[0]!.n);

describe('saved NDRs with no first message', () => {
  it('the app stops between saving an NDR and its first message during the first import: the next start contacts it, within MAX_AUTO_OPEN', async () => {
    const ndrs = addMany(5, { brand: 'boAt' });
    const crashing = await makeSync({ maxAutoOpen: 3, engine: stopsOnStart(2) });
    await expect(crashing.firstImport()).rejects.toThrow('the app stopped');
    expect(await ndrCount()).toBe(2);
    expect(await chatsFor(ndrs[1]!.awb)).toHaveLength(0);

    const timers = handTimers();
    await firstTick(await makeSync({ maxAutoOpen: 3, timers }), timers);

    expect(await chatsFor(ndrs[1]!.awb)).toHaveLength(1);
    expect(await ndrCount()).toBe(5);
    // NDRs 1, 2 and 3 have chats; 4 and 5 wait for MAX_AUTO_OPEN.
    expect(await liveChats()).toBe(3);
    for (const n of ndrs.slice(3)) expect(await chatsFor(n.awb)).toHaveLength(0);
  });

  it('the app stops between saving a new NDR of a later poll and its first message: the next start contacts it with no limit', async () => {
    addMany(3, { brand: 'boAt' });
    await (await makeSync({ maxAutoOpen: 3 })).firstImport();
    const fresh = w.fake.addNdr(KEY, { brand: 'Wakefit' });
    await expect((await makeSync({ maxAutoOpen: 3, engine: stopsOnStart(1) })).poll()).rejects.toThrow('the app stopped');
    expect(await chatsFor(fresh.awb)).toHaveLength(0);

    const timers = handTimers();
    await firstTick(await makeSync({ maxAutoOpen: 3, timers }), timers);
    expect(await chatsFor(fresh.awb)).toHaveLength(1);
    expect(await liveChats()).toBe(4);
  });

  it('at start, an NDR the TMS closed in the meantime is not contacted, and is saved as closed', async () => {
    addMany(1, { brand: 'boAt' });
    await (await makeSync()).firstImport();
    const fresh = w.fake.addNdr(KEY, { brand: 'Wakefit' });
    await expect((await makeSync({ engine: stopsOnStart(1) })).poll()).rejects.toThrow('the app stopped');
    w.fake.closeNdr(KEY, fresh.awb);

    const timers = handTimers();
    await firstTick(await makeSync({ timers }), timers);
    expect(await chatsFor(fresh.awb)).toHaveLength(0);
    const [n] = await w.db<{ tms_status: string }>`select tms_status from ndrs where ndr_id = ${fresh.ndr_id}`;
    expect(n!.tms_status).toBe('closed');
  });

  it('the 6-hour full read contacts a first-import NDR once a chat closes, never one that had a chat, and none the TMS closed', async () => {
    const ndrs = addMany(6, { brand: 'boAt' });
    const sync = await makeSync({ maxAutoOpen: 3 });
    await sync.firstImport();
    expect(await liveChats()).toBe(3);

    const [done] = await chatsFor(ndrs[0]!.awb);
    await w.db`update conversations set state = 'resolved', next_action = null, next_action_at = null where id = ${done!.id}`;
    w.fake.closeNdr(KEY, ndrs[0]!.awb);
    w.fake.closeNdr(KEY, ndrs[3]!.awb);
    await sync.fullRead();

    expect(await chatsFor(ndrs[0]!.awb)).toHaveLength(1);
    expect(await chatsFor(ndrs[3]!.awb)).toHaveLength(0);
    expect(await chatsFor(ndrs[4]!.awb)).toHaveLength(1);
    expect(await chatsFor(ndrs[5]!.awb)).toHaveLength(0);
    expect(await liveChats()).toBe(4);
  });
});
