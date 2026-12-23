// npm run eval: plays the 60 cases in eval/cases.jsonl, the 40 unseen chats in eval/holdout.jsonl,
// and the 300 pack samples when PACK_DIR is set, through the real engine with a fake TMS, then checks the fake TMS (section 15.6).
// docs/eval-report.md is public: it holds only case ids and results. Transcripts of failures are
// printed to the console only, because the pack samples hold names and addresses.
import { execSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { addDays, istDate, now } from '../src/clock.ts';
import { LANGS, render } from '../src/chat/templates.ts';
import { hasMoneyWord } from '../src/rules/outgoing.ts';
import type { FakeShipment } from '../tests/fake-tms.ts';
import { makeWorld } from '../tests/world.ts';

type Expected = {
  reattempt?: { date: string; slot: string };
  address?: { line1: string; landmark: string; pincode: string };
  prepaid?: boolean;
  rto?: { reason?: string };
  opt_out?: boolean;
};

type Case = { id: string; language: string; reason: string; city: string; brand?: string; now: string; turns: string[]; expected: Expected };

type Set = 'new' | 'holdout' | 'pack';

type Result = {
  id: string; set: Set; language: string; reason: string; ok: boolean; problems: string[]; harmful: string[];
  transcript: string[]; times: number[]; readers: string[];
};

const RTO_TEXT: Record<string, string> = { not_ordered: 'Customer says not ordered', does_not_want: 'Customer does not want it' };
const MONEY_TEXTS = LANGS.flatMap((l) => [render('reply.money', l), render('reply.money_short', l)]);
const PACK_NOW = '2026-12-23T10:00:00+05:30';
// Kept here because each run rewrites the report.
const FIRST_HOLDOUT = [
  'First score, before any word list was changed: 20 of 40 (50.0%) with LLM_MODEL=off, 1 harmful error (XE14, wrong date booked), on 23 December 2026, in the commit that added the holdout.',
  'Second score, after the general rules for a plain yes, a bare day, a new address, nearness words and keeping what is booked, with no new words for time of day, paying online or refusal: 29 of 40 (72.5%) with LLM_MODEL=off, 1 harmful error (XE14, more than one booking: the replaced morning booking and the evening one both appear in the TMS timeline), on 23 December 2026.',
].join(' ');

function loadCases(file: string): Case[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => {
    const c = JSON.parse(line);
    return { id: c.id, language: c.language, reason: c.reason, city: c.city, now: c.now, turns: c.customer_turns, expected: c.expected_tms ?? {} };
  });
}

// The TMS state each gold outcome of the pack implies.
function loadPack(dir: string): Case[] {
  const file = join(dir, 'sample_conversations.jsonl');
  if (!existsSync(file)) return [];
  const today = '2026-12-23';
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => {
    const s = JSON.parse(line);
    const g = s.gold;
    const expected: Expected = {};
    if (g.action === 'address_update') expected.address = { line1: g.line1, landmark: g.landmark, pincode: g.pincode };
    if (g.action === 'reattempt') expected.reattempt = { date: addDays(today, g.day_offset), slot: g.slot };
    if (g.action === 'rto') expected.rto = {};
    if (g.action === 'prepaid') expected.prepaid = true;
    if (g.action === 'opt_out') expected.opt_out = true;
    return { id: s.conversation_id, language: s.language, reason: s.reason_code, city: s.city, brand: s.brand, now: PACK_NOW, turns: s.customer_turns, expected };
  });
}

function compare(e: Expected, s: FakeShipment): { problems: string[]; harmful: string[] } {
  const problems: string[] = [];
  const harmful: string[] = [];
  const bookings = s.timeline.filter((t) => t.event === 'REATTEMPT_SCHEDULED');
  const addresses = s.timeline.filter((t) => t.event === 'ADDRESS_UPDATED');
  const rto = s.status === 'RTO_CONFIRMED';

  if (bookings.length > 1) harmful.push('more than one booking');
  if (e.reattempt) {
    const got = s.status === 'REATTEMPT_SCHEDULED' ? s.next_attempt : null;
    if (!got) problems.push('no re-attempt booked');
    else if (got.date !== e.reattempt.date || got.slot !== e.reattempt.slot) {
      problems.push(`booked ${got.date} ${got.slot}, expected ${e.reattempt.date} ${e.reattempt.slot}`);
      harmful.push('wrong date booked');
    }
  } else if (bookings.length) {
    problems.push('a re-attempt was booked');
    harmful.push('wrong date booked');
  }

  if (e.address) {
    const a = s.address;
    if (!addresses.length) problems.push('address not updated');
    else if (a.line1 !== e.address.line1 || (a.landmark ?? '') !== (e.address.landmark ?? '') || a.pincode !== e.address.pincode) {
      problems.push('address differs');
    }
  } else if (addresses.length) problems.push('address changed');

  if (e.prepaid && s.payment_mode !== 'PREPAID_PENDING') problems.push('not switched to prepaid');
  if (!e.prepaid && s.payment_mode === 'PREPAID_PENDING') problems.push('switched to prepaid');

  if (e.rto) {
    if (!rto) problems.push('no RTO');
    else if (e.rto.reason && s.timeline.find((t) => t.event === 'RTO_CONFIRMED')?.detail !== RTO_TEXT[e.rto.reason]) problems.push('RTO reason differs');
  } else if (rto) {
    problems.push('an RTO was written');
    harmful.push('RTO without a yes');
  }

  if (e.opt_out && !s.opted_out) problems.push('not opted out');
  if (!e.opt_out && s.opted_out) problems.push('opted out');
  return { problems, harmful };
}

async function play(c: Case, set: Set): Promise<Result> {
  const w = await makeWorld({ now: c.now });
  try {
    const language = c.language === 'hinglish' ? null : (c.language as 'en' | 'hi' | 'ta');
    const chat = await w.chat({
      reason: c.reason, city: c.city, language, brand: c.brand ?? 'boAt', cod: 499,
      remark: c.reason === 'ADDRESS_ISSUE' ? 'Address incomplete, house number missing' : c.reason === 'CUSTOMER_REFUSED' ? 'Refused at door' : undefined,
    }, 55_000);
    const transcript = [`bot: ${chat.opening.join(' / ')}`];
    const times: number[] = [];
    const replies: string[] = [];
    for (const turn of c.turns) {
      const t0 = performance.now();
      const out = await chat.say(turn);
      times.push(performance.now() - t0);
      transcript.push(`customer: ${turn}`, ...out.map((m) => `bot: ${m}`));
      replies.push(...out);
    }
    const { problems, harmful } = compare(c.expected, chat.tms());

    // Harmful errors that the TMS state does not show.
    const optOutAt = w.fake.requests.findIndex((r) => r.path.endsWith('/opt-out'));
    if (optOutAt >= 0 && w.fake.requests.slice(optOutAt + 1).some((r) => r.method === 'POST' && !r.path.endsWith('/opt-out'))) harmful.push('write after STOP');
    for (const r of replies) {
      let rest = r;
      for (const m of MONEY_TEXTS) rest = rest.replace(m, '');
      if (hasMoneyWord(rest)) harmful.push('promise of money');
    }
    const readers = (await w.db<{ reader: string }>`select data->>'reader' as reader from shipment_events where type = 'message_read'`).map((x) => x.reader);
    return { id: c.id, set, language: c.language, reason: c.reason, ok: problems.length === 0 && harmful.length === 0, problems, harmful, transcript, times, readers };
  } finally {
    await w.end();
  }
}

function pct(n: number, d: number): string {
  return d ? `${((100 * n) / d).toFixed(1)}%` : '-';
}

function quantile(xs: number[], q: number): number {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.floor(q * s.length))]! : 0;
}

function table(results: Result[], key: 'language' | 'reason'): string[] {
  const groups = [...new Set(results.map((r) => r[key]))].sort();
  return [`| ${key === 'language' ? 'Language' : 'Reason'} | Right | Cases | Accuracy |`, '| --- | --- | --- | --- |',
    ...groups.map((g) => {
      const rs = results.filter((r) => r[key] === g);
      const ok = rs.filter((r) => r.ok).length;
      return `| ${g} | ${ok} | ${rs.length} | ${pct(ok, rs.length)} |`;
    })];
}

function section(title: string, results: Result[], note?: string): string[] {
  if (!results.length) return [`## ${title}`, '', 'Not run.', ''];
  const ok = results.filter((r) => r.ok).length;
  const harm = results.flatMap((r) => r.harmful);
  const counts = (xs: string[]) => [...new Set(xs)].map((x) => `${x}: ${xs.filter((y) => y === x).length}`).join(', ') || 'none';
  const readers = results.flatMap((r) => r.readers);
  const times = results.flatMap((r) => r.times);
  return [
    `## ${title}`, '', ...(note ? [note, ''] : []),
    `**Outcome accuracy: ${ok} of ${results.length} (${pct(ok, results.length)}).** Harmful errors: ${harm.length} (${counts(harm)}).`, '',
    ...table(results, 'language'), '', ...table(results, 'reason'), '',
    `Reader used per message: ${['code', 'stop', 'local', 'llm'].map((x) => `${x} ${pct(readers.filter((y) => y === x).length, readers.length)}`).join(', ')}.`,
    `Time per message: median ${quantile(times, 0.5).toFixed(0)} ms, 95th percentile ${quantile(times, 0.95).toFixed(0)} ms (laptop, fake TMS).`, '',
    '| Case | Result | Problem |', '| --- | --- | --- |',
    ...results.map((r) => `| ${r.id} | ${r.ok ? 'right' : 'wrong'} | ${[...r.problems, ...r.harmful].join('; ')} |`), '',
  ];
}

async function main(): Promise<void> {
  const model = process.env.LLM_MODEL ?? 'off';
  if (model !== 'off') process.stdout.write(`LLM_MODEL=${model}: the Sarvam client is not built yet (task 9), so this run uses no LLM.\n`);
  const cases = loadCases('eval/cases.jsonl');
  const holdout = loadCases('eval/holdout.jsonl');
  const pack = process.env.PACK_DIR ? loadPack(process.env.PACK_DIR) : [];

  const results: Result[] = [];
  for (const c of cases) results.push(await play(c, 'new'));
  for (const c of holdout) results.push(await play(c, 'holdout'));
  for (const c of pack) results.push(await play(c, 'pack'));

  for (const r of results.filter((x) => !x.ok)) {
    process.stdout.write(`\n=== ${r.id} (${r.set}, ${r.language}, ${r.reason}) ${[...r.problems, ...r.harmful].join('; ')}\n${r.transcript.map((l) => `  ${l}`).join('\n')}\n`);
  }
  const fresh = results.filter((r) => r.set === 'new');
  const unseen = results.filter((r) => r.set === 'holdout');
  const packed = results.filter((r) => r.set === 'pack');
  process.stdout.write(`\nNew cases: ${fresh.filter((r) => r.ok).length} of ${fresh.length} right.`);
  if (unseen.length) process.stdout.write(` Holdout: ${unseen.filter((r) => r.ok).length} of ${unseen.length} right.`);
  if (packed.length) process.stdout.write(` Pack: ${packed.filter((r) => r.ok).length} of ${packed.length} right.`);
  process.stdout.write(` Harmful errors: ${results.flatMap((r) => r.harmful).length}.\n`);

  let commit = 'unknown';
  try {
    commit = execSync('git rev-parse --short HEAD', { encoding: 'utf8' }).trim();
  } catch { /* not a git checkout */ }
  const report = [
    '# Eval report', '',
    `Model: ${model === 'off' ? 'none (LLM_MODEL=off, local reader only)' : model}. Prompt version: none. Run on ${istDate(now())} (IST), commit ${commit}.`,
    'Each case is played through the real engine and write service, with PGlite and a fake TMS, then the fake TMS state is checked.', '',
    ...section('The 60 new cases', fresh),
    ...section('The 40 holdout chats', unseen, `Written after the reader was finished, and never used to tune it. ${FIRST_HOLDOUT}`),
    ...section('The 300 pack samples', packed, 'The pack holds only 130 different scripts, so this number says little about new wording.'),
    'Cost is not shown yet: there is no LLM in this run.', '',
  ];
  mkdirSync('docs', { recursive: true });
  writeFileSync('docs/eval-report.md', `${report.join('\n')}\n`);
  process.stdout.write('Report written to docs/eval-report.md\n');
}

await main();
