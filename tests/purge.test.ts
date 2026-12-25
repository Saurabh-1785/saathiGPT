// scripts/purge.ts: deletes test-hook or demo chats, never live ones. PGlite and the fake TMS.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { purge, purgeKind } from '../scripts/purge.ts';
import * as q from '../src/db/queries.ts';
import { makeOpsApp } from './ops-app.ts';

const JUDGE = 'judge_key';
let a: Awaited<ReturnType<typeof makeOpsApp>>;
let printed: string[];

beforeEach(async () => {
  a = await makeOpsApp();
  a.fake.addTenant(JUDGE);
  printed = [];
});
afterEach(async () => {
  await a.end();
});

const run = (kind: 'eval' | 'demo', yes: boolean) => purge(a.db, { kind, yes, print: (line) => printed.push(line) });
const TABLES = ['tenants', 'shipments', 'ndrs', 'conversations', 'messages', 'proposals', 'tms_writes', 'shipment_events', 'opt_outs', 'llm_calls', 'app_settings'];
async function rows(where = ''): Promise<string> {
  const all = [];
  for (const t of TABLES) all.push(await a.db.query(`select * from ${t} x ${where} order by x::text`, []));
  return JSON.stringify(all);
}

// One booked chat, one STOP, with every kind of row a chat can have.
async function chatsOf(source: 'live' | 'demo', phone: string) {
  const book = await a.chat({ source });
  await book.say('kal subah bhej do');
  await book.say('haan');
  const [m] = await a.db<{ id: string }>`select id::text as id from messages where conversation_id = ${book.id} and sender = 'customer' limit 1`;
  await q.insertLlmCall(a.db, { provider: 'fake', model: 'm', promptVersion: 'v1', inputTokens: 1, cachedTokens: 0, outputTokens: 1, costInr: 0.01, latencyMs: 1, result: 'ok', conversationId: book.id, messageId: m!.id });
  const stop = await a.chat({ source, phone });
  await stop.say('STOP');
  const open = await a.chat({ source });
  return { book, stop, open };
}

// A judge's chat through the test hook, on the judge's own key.
async function judgeChat(key = JUDGE) {
  const { awb } = a.fake.addNdr(key, { language: 'en' });
  const start = await a.app.inject({ method: 'POST', url: '/api/eval/conversations', payload: { awb, tms_api_key: key } });
  const id = start.json().conversation_id;
  for (const text of ['tomorrow evening', 'yes']) await a.app.inject({ method: 'POST', url: `/api/eval/conversations/${id}/messages`, payload: { text } });
  return { id, awb };
}

it('without --yes it shows the count and deletes nothing', async () => {
  await chatsOf('demo', '9000011111');
  const before = await rows();
  expect(await run('demo', false)).toMatchObject({ chats: 3, deleted: false });
  expect(await rows()).toBe(before);
  expect(printed.join('\n')).toMatch(/3 chats/);
  expect(printed.join('\n')).toMatch(/--yes/);
});

describe('--kind demo', () => {
  it('deletes the demo chats with everything in them, and leaves live and test-hook chats as they are', async () => {
    const live = await chatsOf('live', '9000022222');
    const judge = await judgeChat();
    const kept = await rows();
    const demo = await chatsOf('demo', '9000011111');
    expect(await run('demo', true)).toMatchObject({ chats: 3, deleted: true });

    const ids = [demo.book.id, demo.stop.id, demo.open.id];
    for (const t of ['messages', 'proposals', 'tms_writes', 'shipment_events', 'llm_calls', 'opt_outs']) {
      expect(await a.db.query(`select 1 from ${t} where conversation_id::text = any ($1::text[])`, [`{${ids.join(',')}}`]), t).toEqual([]);
    }
    expect((await a.db`select id from conversations`).map((r) => r.id).sort()).toEqual([live.book.id, live.stop.id, live.open.id, judge.id].sort());
    // Every row from before is still there, unchanged.
    const now = JSON.parse(await rows()).flat().map((r: object) => JSON.stringify(r));
    for (const r of JSON.parse(kept).flat()) expect(now).toContain(JSON.stringify(r));
  });

  it('a STOP stays final, and no customer of a deleted chat is contacted again', async () => {
    const demo = await chatsOf('demo', '9000011111');
    await run('demo', true);
    expect(await q.shipmentOptedOut(a.db, demo.stop.shipmentId)).toBe(true);
    expect(await q.uncontactedNdrs(a.db, a.tenantId)).toEqual([]);
  });

  it('the list of played customers goes too, so fill-demo can start again', async () => {
    await q.saveSetting(a.db, 'fill_demo', { CONV001: 'x' });
    await q.saveSetting(a.db, 'tms_change_policy', { second_address: 'human' });
    await run('demo', true);
    expect(await q.getSetting(a.db, 'fill_demo')).toBeUndefined();
    expect(await q.getSetting(a.db, 'tms_change_policy')).toEqual({ second_address: 'human' });
  });
});

describe('--kind eval', () => {
  it('deletes the judges\' tenants with their keys, shipments and chats, and nothing of our own tenant', async () => {
    await chatsOf('live', '9000022222');
    await chatsOf('demo', '9000011111');
    const kept = await rows();
    await judgeChat();
    expect(await run('eval', true)).toMatchObject({ chats: 1, tenants: 1, deleted: true });
    expect(await rows()).toBe(kept);
  });

  it('a test-hook chat on our own key goes, but our tenant stays', async () => {
    await judgeChat('tms_own_key');
    expect(await run('eval', true)).toMatchObject({ chats: 1, tenants: 0 });
    expect(await a.db`select id from conversations`).toEqual([]);
    expect(await a.db`select id from tenants`).toHaveLength(1);
  });
});

it('the timeline is append-only again afterwards, also when the purge fails', async () => {
  await chatsOf('live', '9000022222');
  await chatsOf('demo', '9000011111');
  await run('demo', true);
  await expect(a.db`delete from shipment_events`).rejects.toThrow(/append-only/);
  await expect(a.db.begin(async (tx) => {
    await purge(tx, { kind: 'demo', yes: true, print: () => {} });
    throw new Error('stopped');
  })).rejects.toThrow('stopped');
  await expect(a.db`delete from shipment_events`).rejects.toThrow(/append-only/);
});

it('only eval and demo are accepted, never live', () => {
  expect(purgeKind('eval')).toBe('eval');
  expect(purgeKind('demo')).toBe('demo');
  for (const k of ['live', 'LIVE', '', undefined, 'all', 'demo,live']) expect(() => purgeKind(k)).toThrow(/eval or demo/);
});
