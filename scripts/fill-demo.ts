// npm run fill-demo: fills the console with simulated customers, so that a judge does not see an empty list.
//
//   npm run fill-demo -- --dry-run    counts what it would do; changes nothing and does not call the TMS
//   npm run fill-demo                 plays them; run it again to go on where it stopped
//
// 40 of the 300 sample customers of the pack write to our bot, through the real engine and the real TMS,
// on our own tenant (TMS_API_KEY and DATABASE_URL in .env). The chats are saved with source 'demo'.
// Why the numbers are honest:
// - The 40 come from a shuffle with a fixed seed. Nobody picked them, so the rescue rate is not our choice.
// - A customer no open NDR fits is skipped and counted. No other customer takes the place.
// - Every time is the real time of the message.
// The live app shares the TMS key, so this script makes at most 14 calls in 61 seconds. 40 chats take about
// 10 minutes. Ctrl+C finishes the chat that is running and stops. It prints only counts.
// Afterwards restart the live app once: it reads its reminders from the database only when it starts.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { istDate, now } from '../src/clock.ts';
import { type Config, loadConfig } from '../src/config.ts';
import { keyHash } from '../src/crypto.ts';
import { connect } from '../src/db/client.ts';
import * as q from '../src/db/queries.ts';
import { createServices, type Services } from '../src/server.ts';

export type Sample = { id: string; reason: string; city: string; turns: string[] };

const HOW_MANY = 40;
const SEED = 20261225;
const MAX_CALLS = 14;
// A little over 61 seconds: the TMS counts when a call arrives, and the first one can take longer than the 15th.
const WINDOW_MS = 65_000;
// Nobody waits for an answer here, so a message may wait for its turn at the TMS limit.
const DEADLINE_MS = 3 * 60_000;
const WRITES_WAIT_MS = 16 * 60_000;
// app_settings: which NDR each sample customer plays on, saved before the chat starts.
const SETTING = 'fill_demo';

// ---------- which customers ----------

// Random numbers from 0 to 1 that are the same on every run (mulberry32).
function randomFrom(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

export function pickSamples(all: Sample[], n = HOW_MANY): Sample[] {
  const list = [...all].sort((a, b) => (a.id < b.id ? -1 : 1));
  const random = randomFrom(SEED);
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [list[i], list[j]] = [list[j]!, list[i]!];
  }
  return list.slice(0, n);
}

function loadSamples(dir: string): Sample[] {
  const file = join(dir, 'sample_conversations.jsonl');
  if (!existsSync(file)) throw new Error('sample_conversations.jsonl is not in PACK_DIR');
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => {
    const s = JSON.parse(line);
    return { id: s.conversation_id, reason: s.reason_code, city: s.city, turns: s.customer_turns };
  });
}

// ---------- playing ----------

type FillServices = Pick<Services, 'engine'> & { ops: Pick<Services['ops'], 'db' | 'tms' | 'tenantFor'> };
export type FillResult = { played: number; already: number; skipped: number; stopped: boolean };

export async function fillDemo(o: {
  services: FillServices;
  tenantId: string;
  pilotBrands: string[];
  samples: Sample[];
  print: (line: string) => void;
  dryRun?: boolean;
  shouldStop?: () => boolean;
}): Promise<FillResult> {
  const { engine, ops: { db, tms, tenantFor } } = o.services;
  const taken = (await q.getSetting<Record<string, string>>(db, SETTING)) ?? {};
  const result: FillResult = { played: 0, already: 0, skipped: 0, stopped: false };
  const skippedBy: Record<string, number> = {};

  // The first NDR that fits and that the TMS still has open.
  async function findNdr(s: Sample) {
    const others = new Set(Object.entries(taken).filter(([id]) => id !== s.id).map(([, ndrId]) => ndrId));
    for (const n of await q.freeNdrs(db, { tenantId: o.tenantId, brands: o.pilotBrands, reason: s.reason, city: s.city })) {
      if (others.has(n.id)) continue;
      if (o.dryRun) return n;
      const inTms = await tms.findNdr(await tenantFor(o.tenantId), n.awb, { priority: 3 });
      if (inTms?.ndr_id === n.tms_ndr_id && inTms.status !== 'closed') return n;
      await q.markNdrClosed(db, n.id);
    }
    return null;
  }

  async function startChat(s: Sample): Promise<{ id: string; turns: number } | null> {
    const n = await findNdr(s);
    if (!n) return null;
    taken[s.id] = n.id;
    if (o.dryRun) return { id: '', turns: 0 };
    await q.saveSetting(db, SETTING, taken);
    const { conversationId } = await engine.startConversation({ tenantId: o.tenantId, shipmentId: n.shipment_id, ndrId: n.id, source: 'demo' });
    return { id: conversationId, turns: 0 };
  }

  for (const s of o.samples) {
    if (o.shouldStop?.()) {
      result.stopped = true;
      break;
    }
    const before = taken[s.id] ? await q.demoChat(db, taken[s.id]!) : undefined;
    if (before && before.turns >= s.turns.length) {
      result.already++;
      continue;
    }
    const chat = before ?? (await startChat(s));
    if (!chat) {
      result.skipped++;
      skippedBy[s.reason] = (skippedBy[s.reason] ?? 0) + 1;
      continue;
    }
    // A chat that was cut off goes on with the message that comes next.
    if (!o.dryRun) for (const text of s.turns.slice(chat.turns)) await engine.handleCustomerMessage(chat.id, text, { deadlineAt: now().getTime() + DEADLINE_MS });
    result.played++;
    if (!o.dryRun && result.played % 5 === 0) o.print(`${result.played} played`);
  }

  o.print(`${o.samples.length} customers chosen: ${o.dryRun ? 'would play' : 'played'} ${result.played}, already played ${result.already}, skipped ${result.skipped}`);
  if (result.skipped) o.print(`skipped, no open NDR of a pilot brand with the same reason and city: ${Object.entries(skippedBy).map(([reason, n]) => `${reason} ${n}`).join(', ')}`);
  if (result.stopped) o.print('stopped early; run it again to go on');
  return result;
}

// ---------- the command ----------

// The settings of the live app, but with half of the TMS limit, no polling and always the real clock.
export function fillConfig(env: Record<string, string | undefined>): Config {
  return loadConfig({ ...env, TMS_WINDOW_MAX: String(MAX_CALLS), TMS_WINDOW_MS: String(WINDOW_MS), SYNC_ENABLED: 'false', FAKE_NOW: undefined });
}

const print = (line: string) => void process.stdout.write(`${line}\n`);

// A write the TMS has not answered yet is retried in the background for up to 15 minutes.
async function waitForWrites(db: Services['ops']['db']): Promise<void> {
  const until = now().getTime() + WRITES_WAIT_MS;
  let open = await q.openDemoWork(db);
  if (open.writes) print(`waiting for the TMS to answer ${open.writes} writes`);
  while (open.writes && now().getTime() < until) {
    await sleep(10_000);
    open = await q.openDemoWork(db);
  }
  if (open.writes) print(`${open.writes} writes are still open; the live app retries them after its next restart`);
  if (open.timers) print(`${open.timers} chats wait for a reminder or a hand-off; restart the live app once, so that it knows them`);
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { 'dry-run': { type: 'boolean', default: false } } });
  const dryRun = values['dry-run'];
  const config = fillConfig(process.env);
  const samples = pickSamples(loadSamples(process.env.PACK_DIR ?? './data/pack'));
  const db = connect(config.DATABASE_URL);
  // `ready` is never called: it would run migrations, and the reminders of the live app's own chats.
  const services = createServices({ config, db });
  let stop = false;
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      if (!stop) print('stopping after this chat');
      stop = true;
    });
  }
  try {
    const tenant = await q.tenantByKey(db, keyHash(config.TMS_API_KEY));
    if (tenant?.kind !== 'own') throw new Error('TMS_API_KEY is not the own tenant of this database; start the app on it first');
    await services.ops.tenantFor(tenant.id).catch(() => {
      throw new Error('ENCRYPTION_KEY is not the one this database was filled with');
    });
    // The day's LLM limit counts what the live app has already spent.
    services.llm?.addSpent(await q.llmCostSince(db, new Date(`${istDate()}T00:00:00+05:30`)));
    // The run before may have used its 14 calls a moment ago, and this one starts counting at 0.
    if (!dryRun && (await q.getSetting(db, SETTING))) {
      print('going on; waiting a minute first, so that both runs together stay under the TMS limit');
      await sleep(WINDOW_MS);
    }
    await fillDemo({ services, tenantId: tenant.id, pilotBrands: config.PILOT_BRANDS, samples, print, dryRun, shouldStop: () => stop });
    if (!dryRun) await waitForWrites(db);
  } finally {
    services.stop();
    await db.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    process.stderr.write(`fill-demo failed: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  });
}
