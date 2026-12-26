// The customer chat (section 9.4). The token in the link is the only credential; it is never logged
// (the request log has the route pattern, not the URL) and never repeated in an answer.
// The page checks for new messages every 3 seconds; with nothing new the answer comes from memory
// (src/live.ts), so an open chat does not keep the database awake (rule 9).
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Engine } from '../chat/engine.ts';
import { now } from '../clock.ts';
import type { Db } from '../db/client.ts';
import * as q from '../db/queries.ts';
import { lastSeq, lastWriter, noteSeq, noteWriter, type Writer } from '../live.ts';
import { checkStop } from '../read/stop.ts';
import { ApiError } from './errors.ts';

export type ChatDeps = {
  db: Db;
  engine: Pick<Engine, 'handleCustomerMessage'>;
  // CHAT_DEADLINE_MS
  deadlineMs: number;
  ready: () => Promise<void>;
};

type Reply = { accepted_seq: number; messages: ReturnType<typeof view>[] };

const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const PER_MINUTE = 20;
const MAX_REMEMBERED = 20_000;
// 2,000 Hindi or Tamil letters are 6 KB, or 12 KB when the sender writes each one as \uXXXX. The test hook
// for messages takes the same.
export const MESSAGE_BODY_LIMIT = 16 * 1024;

const MessageBody = z.object({
  text: z.string().trim().min(1).max(2000),
  client_msg_id: z.string().regex(/^[A-Za-z0-9_.:-]{1,64}$/),
});
const After = z.object({ after: z.coerce.number().int().min(0).default(0) });

const FROM = { customer: 'me', agent: 'bot', human: 'team' } as const;

function view(m: q.ChatMessage) {
  return {
    seq: m.seq,
    from: FROM[m.sender],
    text: m.body,
    at: new Date(m.created_at).toISOString(),
    // The page matches its own unsent bubbles to saved messages by this id.
    ...(m.sender === 'customer' && m.client_msg_id ? { client_msg_id: m.client_msg_id } : {}),
  };
}

const writerOf = (mode: 'agent' | 'human'): Writer => (mode === 'human' ? 'team' : 'bot');

const notFound = () => new ApiError(404, 'not_found', 'Not found.');

function bounded<K, V>(map: Map<K, V>, key: K, value: V): void {
  map.set(key, value);
  if (map.size > MAX_REMEMBERED) map.delete(map.keys().next().value!);
}

export async function chatRoutes(app: FastifyInstance, d: ChatDeps): Promise<void> {
  // token → conversation id. A token never changes its chat, so this may be kept.
  const ids = new Map<string, string>();
  // token → send times in the last minute.
  const sends = new Map<string, number[]>();
  // `${conversation}:${client_msg_id}` → the answer being worked on, so a double tap waits for it.
  const working = new Map<string, Promise<Reply>>();

  async function conversationFor(token: string): Promise<string> {
    if (!TOKEN.test(token)) throw notFound();
    const known = ids.get(token);
    if (known) return known;
    await d.ready();
    const c = await q.chatByToken(d.db, token);
    if (!c) throw notFound();
    bounded(ids, token, c.id);
    return c.id;
  }

  // Reads the chat and remembers who writes in it, unless a takeover or hand-back was noted meanwhile.
  async function readChat(token: string) {
    const known = ids.get(token);
    const before = known && lastWriter(known);
    const c = await q.chatByToken(d.db, token);
    if (!c) throw notFound();
    if (lastWriter(c.id) === before) noteWriter(c.id, writerOf(c.mode));
    return c;
  }

  function tooMany(token: string): boolean {
    const t = now().getTime();
    const recent = (sends.get(token) ?? []).filter((at) => at > t - 60_000);
    if (recent.length >= PER_MINUTE) return true;
    recent.push(t);
    sends.delete(token);
    bounded(sends, token, recent);
    return false;
  }

  async function handle(token: string, conversationId: string, text: string, clientMsgId: string): Promise<Reply> {
    let seq = await q.seqOfClientMessage(d.db, conversationId, clientMsgId);
    if (seq === undefined) {
      const c = await q.chatByToken(d.db, token);
      if (!c) throw notFound();
      if (c.opted_out) throw new ApiError(409, 'opted_out', 'This chat is closed.');
      await d.engine.handleCustomerMessage(conversationId, text, { deadlineAt: now().getTime() + d.deadlineMs, clientMsgId });
      seq = await q.seqOfClientMessage(d.db, conversationId, clientMsgId);
      if (seq === undefined) throw new Error('the customer message was not saved');
    }
    // The same answer for the first try and every repeat: what we sent after this message.
    const replies = await q.repliesTo(d.db, conversationId, seq);
    return { accepted_seq: seq, messages: replies.map(view) };
  }

  app.get('/api/chat/:token', async (req) => {
    const { token } = req.params as { token: string };
    if (!TOKEN.test(token)) throw notFound();
    await d.ready();
    const c = await readChat(token);
    bounded(ids, token, c.id);
    const messages = await q.chatMessages(d.db, c.id, 0);
    if (messages.length) noteSeq(c.id, messages.at(-1)!.seq);
    return {
      brand: c.brand,
      item: c.item,
      language: c.reply_language,
      can_write: !c.opted_out,
      // The header says "Automated assistant", or "Dellivery team" after a takeover.
      writer: writerOf(c.mode),
      messages: messages.map(view),
    };
  });

  app.get('/api/chat/:token/messages', async (req) => {
    const { token } = req.params as { token: string };
    const after = After.safeParse(req.query);
    if (!after.success) throw new ApiError(400, 'invalid_request', 'after must be a whole number.');
    const id = await conversationFor(token);
    const seen = after.data.after;
    const known = lastSeq(id);
    // The page changes its header by this, so a takeover shows with no new message.
    const writer = lastWriter(id) ?? writerOf((await readChat(token)).mode);
    if (known !== undefined && seen >= known) return { messages: [], last_seq: seen, writer };

    const rows = await q.chatMessages(d.db, id, seen);
    if (rows.length) noteSeq(id, rows.at(-1)!.seq);
    else if (known === undefined) noteSeq(id, await q.lastSeqOf(d.db, id));
    return { messages: rows.map(view), last_seq: rows.length ? rows.at(-1)!.seq : seen, writer };
  });

  app.post('/api/chat/:token/messages', { bodyLimit: MESSAGE_BODY_LIMIT }, async (req) => {
    const { token } = req.params as { token: string };
    const id = await conversationFor(token);
    const body = MessageBody.safeParse(req.body);
    if (!body.success) throw new ApiError(400, 'invalid_request', 'text must be 1 to 2,000 characters, with a client_msg_id.');
    const { text, client_msg_id: clientMsgId } = body.data;
    // A STOP is always accepted, even above the limit.
    if (checkStop(text) === 'none' && tooMany(token)) {
      throw new ApiError(429, 'too_many_requests', 'Too many messages. Wait a minute and try again.');
    }

    const key = `${id}:${clientMsgId}`;
    let reply = working.get(key);
    if (!reply) {
      reply = handle(token, id, text, clientMsgId).finally(() => working.delete(key));
      working.set(key, reply);
    }
    return reply;
  });
}
