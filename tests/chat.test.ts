// Section 9.4: the customer chat API, and the /c/ page headers of section 9.8.
// PGlite, the fake TMS and the real engine; the checks look at the database and the fake TMS too.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { render } from '../src/chat/templates.ts';
import type { Db } from '../src/db/client.ts';
import * as q from '../src/db/queries.ts';
import { chatRoutes } from '../src/routes/chat.ts';
import { errorHandling } from '../src/routes/errors.ts';
import { staticRoutes } from '../src/routes/static.ts';
import { makeWorld } from './world.ts';

let w: Awaited<ReturnType<typeof makeWorld>>;
let app: ReturnType<typeof Fastify>;
let queries = 0;

// Counts every query the routes send; the engine keeps its own uncounted Db.
function counting(db: Db): Db {
  const tag = ((strings: TemplateStringsArray, ...values: Parameters<Db>[1][]) => {
    queries++;
    return db(strings, ...values);
  }) as Db;
  return Object.assign(tag, {
    begin: <T>(fn: (tx: Db) => Promise<T>) => {
      queries++;
      return db.begin(fn);
    },
    unsafe: db.unsafe,
    end: db.end,
  });
}

async function makeApp(webRoot?: string) {
  app = Fastify({ bodyLimit: 4096 });
  errorHandling(app);
  await app.register(async (scope: FastifyInstance) => chatRoutes(scope, { db: counting(w.db), engine: w.engine, deadlineMs: 5000, ready: async () => {} }));
  if (webRoot) staticRoutes(app, { root: webRoot });
  await app.ready();
}

beforeEach(async () => {
  w = await makeWorld();
  queries = 0;
  await makeApp();
});
afterEach(async () => {
  await app.close();
  await w.end();
});

async function openChat(o: Parameters<typeof w.chat>[0] = {}) {
  const c = await w.chat({ reason: 'CUSTOMER_NOT_REACHABLE', city: 'Delhi', language: 'en', ...o });
  const [row] = await w.db<{ chat_token: string }>`select chat_token from conversations where id = ${c.conversationId}`;
  return { ...c, token: row!.chat_token };
}

let n = 0;
const post = (token: string, text: string, id = `c-${++n}`) =>
  app.inject({ method: 'POST', url: `/api/chat/${token}/messages`, payload: { text, client_msg_id: id } });
const get = (token: string) => app.inject({ method: 'GET', url: `/api/chat/${token}` });
const since = (token: string, after: number) => app.inject({ method: 'GET', url: `/api/chat/${token}/messages?after=${after}` });
const bookings = (c: Awaited<ReturnType<typeof openChat>>) => c.tms().timeline.filter((e) => e.event === 'REATTEMPT_SCHEDULED');
const customerRows = (conversationId: string) =>
  w.db<{ seq: number; client_msg_id: string | null }>`
    select seq, client_msg_id from messages where conversation_id = ${conversationId} and sender = 'customer' order by seq`;

describe('GET /api/chat/{token}', () => {
  it('answers the brand, item, language, can_write, who is writing, and every message', async () => {
    const c = await openChat();
    const res = await get(c.token);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(Object.keys(body).sort()).toEqual(['brand', 'can_write', 'item', 'language', 'messages', 'writer']);
    expect(body).toMatchObject({ brand: 'boAt', item: 'Earbuds', language: 'en', can_write: true, writer: 'bot' });
    expect(body.messages).toHaveLength(1);
    expect(Object.keys(body.messages[0]).sort()).toEqual(['at', 'from', 'seq', 'text']);
    expect(body.messages[0]).toMatchObject({ seq: 1, from: 'bot', text: c.opening[0] });
  });

  it('an unknown or malformed token is 404 and the answer does not repeat it', async () => {
    const res = await get('A'.repeat(43));
    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe('not_found');
    const bad = await get('not-a-token');
    expect(bad.statusCode).toBe(404);
    expect(bad.body).not.toContain('not-a-token');
  });

  it('shows "team" after a takeover', async () => {
    const c = await openChat();
    const [user] = await w.db<{ id: string }>`
      insert into ops_users (email, name, password_hash) values ('a@x.test', 'Asha', 'x') returning id`;
    await w.db`update conversations set mode = 'human', assigned_to = ${user!.id} where id = ${c.conversationId}`;
    await w.db`insert into messages (conversation_id, seq, sender, body, body_masked, ops_user_id)
      values (${c.conversationId}, 2, 'human', 'Hello, this is Asha', 'Hello, this is Asha', ${user!.id})`;
    const body = (await get(c.token)).json();
    expect(body.writer).toBe('team');
    expect(body.messages.at(-1)).toMatchObject({ seq: 2, from: 'team' });
  });
});

describe('POST /api/chat/{token}/messages', () => {
  it('answers the accepted seq and the replies, and the same client_msg_id again does nothing else', async () => {
    const c = await openChat();
    const first = await post(c.token, 'tomorrow morning', 'c-day');
    expect(first.statusCode).toBe(200);
    expect(Object.keys(first.json()).sort()).toEqual(['accepted_seq', 'messages']);
    expect(first.json().accepted_seq).toBe(2);

    const yes = await post(c.token, 'yes', 'c-yes');
    expect(yes.statusCode).toBe(200);
    expect(yes.json().messages.map((m: { from: string }) => m.from)).toEqual(['bot']);
    expect(bookings(c)).toHaveLength(1);

    // The phone lost the answer and tries again with the same id.
    const again = await post(c.token, 'yes', 'c-yes');
    expect(again.statusCode).toBe(200);
    expect(again.json()).toEqual(yes.json());
    expect(bookings(c)).toHaveLength(1);
    expect((await customerRows(c.conversationId)).map((r) => r.client_msg_id)).toEqual(['c-day', 'c-yes']);
    expect(w.fake.writesTo('reattempt')).toHaveLength(1);
  });

  it('two taps at the same time with the same client_msg_id: one message, one answer', async () => {
    const c = await openChat();
    await post(c.token, 'tomorrow morning');
    const [a, b] = await Promise.all([post(c.token, 'yes', 'c-tap'), post(c.token, 'yes', 'c-tap')]);
    expect(a.statusCode).toBe(200);
    expect(b.json()).toEqual(a.json());
    expect((await customerRows(c.conversationId)).filter((r) => r.client_msg_id === 'c-tap')).toHaveLength(1);
    expect(bookings(c)).toHaveLength(1);
  });

  it('a late confirmation after "noted" comes through ?after= by itself', async () => {
    const c = await openChat();
    await post(c.token, 'tomorrow morning');
    w.fake.failBefore(999);
    const yes = (await post(c.token, 'yes')).json();
    expect(yes.messages.map((m: { text: string }) => m.text)).toEqual([render('write.noted', 'en')]);
    const notedSeq = yes.messages[0].seq as number;

    const nothing = (await since(c.token, notedSeq)).json();
    expect(nothing).toEqual({ messages: [], last_seq: notedSeq, writer: 'bot' });

    w.fake.clearFaults();
    await w.drain();
    const later = (await since(c.token, notedSeq)).json();
    expect(later.last_seq).toBe(notedSeq + 1);
    expect(later.messages).toHaveLength(1);
    expect(later.messages[0]).toMatchObject({ seq: notedSeq + 1, from: 'bot' });
    expect(bookings(c)).toHaveLength(1);
  });

  it('checking for new messages with nothing new is answered from memory, with no database query', async () => {
    const c = await openChat();
    const first = (await since(c.token, 0)).json();
    expect(first.last_seq).toBe(1);
    const before = queries;
    for (let i = 0; i < 5; i++) expect((await since(c.token, 1)).json()).toEqual({ messages: [], last_seq: 1, writer: 'bot' });
    expect(queries).toBe(before);

    // A message saved anywhere in this app is seen on the next check.
    await w.engine.handleCustomerMessage(c.conversationId, 'tomorrow morning', { deadlineAt: Date.now() + 5000 });
    const next = (await since(c.token, 1)).json();
    expect(next.messages.map((m: { from: string }) => m.from)).toEqual(['me', 'bot']);
  });

  it('after a takeover the next check says "team", with no new message and no database query; after the hand-back "bot"', async () => {
    const c = await openChat();
    expect((await since(c.token, 1)).json()).toMatchObject({ messages: [], writer: 'bot' });
    const id = await q.saveOpsUser(w.db, { email: 'a@x.test', name: 'Asha', passwordHash: 'x', role: 'agent', phoneAccess: true });
    const before = queries;
    await w.engine.takeOver(c.conversationId, { id, role: 'agent' });
    expect((await since(c.token, 1)).json()).toEqual({ messages: [], last_seq: 1, writer: 'team' });
    await w.engine.handBack(c.conversationId, { id, role: 'agent' });
    expect((await since(c.token, 1)).json()).toEqual({ messages: [], last_seq: 1, writer: 'bot' });
    expect(queries).toBe(before);
  });

  it('after STOP: one confirmation, can_write is false, and the next message is 409 opted_out', async () => {
    const c = await openChat();
    const stop = await post(c.token, 'STOP');
    expect(stop.statusCode).toBe(200);
    expect(stop.json().messages).toHaveLength(1);
    expect((await get(c.token)).json().can_write).toBe(false);

    const after = await post(c.token, 'hello?');
    expect(after.statusCode).toBe(409);
    expect(after.json().error.code).toBe('opted_out');
    expect(await customerRows(c.conversationId)).toHaveLength(1);
  });

  it('more than 20 messages a minute is 429, but a STOP is still accepted', async () => {
    const c = await openChat();
    for (let i = 0; i < 20; i++) expect((await post(c.token, 'ok')).statusCode).toBe(200);
    const over = await post(c.token, 'ok');
    expect(over.statusCode).toBe(429);
    expect(over.json().error.code).toBe('too_many_requests');
    expect((await post(c.token, 'STOP')).statusCode).toBe(200);
    expect((await get(c.token)).json().can_write).toBe(false);
  }, 30_000);

  it('a bad body is 400 invalid_request', async () => {
    const c = await openChat();
    const noId = await app.inject({ method: 'POST', url: `/api/chat/${c.token}/messages`, payload: { text: 'hi' } });
    expect(noId.statusCode).toBe(400);
    expect(noId.json().error.code).toBe('invalid_request');
    expect((await post(c.token, 'x'.repeat(2001))).statusCode).toBe(400);
    expect((await post(c.token, '   ')).statusCode).toBe(400);
    expect(await customerRows(c.conversationId)).toHaveLength(0);
  });
});

describe('long messages', () => {
  it.each([
    ['Hindi', 'मैं कल शाम को घर पर रहूँगा, पार्सल भेज दीजिए। '], ['Tamil', 'நாளை மாலை வீட்டில் இருப்பேன், பார்சலை அனுப்புங்கள். '],
  ])('a %s message of 2,000 characters is accepted and answered; 2,001 are a 400, and a body over 16 KB is a 413', async (_language, sentence) => {
    const c = await openChat();
    const text = `${sentence.repeat(60).slice(0, 1999)}।`;
    expect(text).toHaveLength(2000);
    const res = await post(c.token, text);
    expect(res.statusCode).toBe(200);
    expect(res.json().messages.length).toBeGreaterThan(0);
    const saved = () => w.db<{ body: string }>`select body from messages where conversation_id = ${c.conversationId} and sender = 'customer'`;
    expect(await saved()).toEqual([{ body: text }]);
    expect((await post(c.token, `${text}।`)).statusCode).toBe(400);
    const tooBig = await post(c.token, text.repeat(4));
    expect([tooBig.statusCode, tooBig.json().error.code]).toEqual([413, 'body_too_large']);
    expect(await saved()).toHaveLength(1);
  });
});

describe('pages (section 9.8)', () => {
  it('/c/{token} sends no-referrer and noindex; /, /demo and /ops serve their own pages', async () => {
    const root = mkdtempSync(join(tmpdir(), 'web-'));
    writeFileSync(join(root, 'chat.html'), '<html>chat</html>');
    writeFileSync(join(root, 'demo.html'), '<html>demo</html>');
    writeFileSync(join(root, 'index.html'), '<html>home</html>');
    await app.close();
    await makeApp(root);

    const chat = await app.inject({ method: 'GET', url: `/c/${'A'.repeat(43)}` });
    expect(chat.statusCode).toBe(200);
    expect(chat.body).toContain('chat');
    expect(chat.headers['referrer-policy']).toBe('no-referrer');
    expect(chat.headers['x-robots-tag']).toBe('noindex');
    expect((await app.inject({ method: 'GET', url: '/demo' })).body).toContain('demo');
    expect((await app.inject({ method: 'GET', url: '/' })).body).toContain('home');
    expect((await app.inject({ method: 'GET', url: '/ops/conversations/x' })).body).toContain('home');
  });
});
