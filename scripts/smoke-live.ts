// Plays 7 chats through the test hooks of a running app, then checks what the TMS holds.
//
//   SMOKE_URL=https://YOUR-SERVICE.code.run npm run smoke
//   SMOKE_URL=http://localhost:18081 npm run smoke -- --check-db   also checks llm_calls (chat 7)
//   add --only=5,7 to run some chats, --show to print the replies with names, numbers and address lines masked
//
// Uses the probe tenant only (TMS_PROBE_KEY, or the key in .cache/probe-key); it never creates one.
// Each chat takes a different open NDR that no smoke run used before (.cache/smoke-used.json).
// At most 28 TMS calls in any 61 seconds on the probe key, counting the script's own calls and
// a cautious estimate of the calls the app makes for each hook request.
// It never prints the key, a phone, a name or an address. --check-db reads SMOKE_DATABASE_URL,
// or DATABASE_URL when that is not set.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import postgres from 'postgres';
import { addDays, istDate, weekday } from '../src/clock.ts';

type Json = any;
type Ndr = { awb: string; reason_code: string; customer: { name: string }; address: { line1: string; pincode: string; city: string } };

const APP = (process.env.SMOKE_URL ?? '').replace(/\/$/, '');
const TMS = process.env.TMS_BASE_URL ?? 'https://d2fx6o52qv8n2b.cloudfront.net';
const KEY_FILE = '.cache/probe-key';
const USED_FILE = '.cache/smoke-used.json';
const FIRST_PAGE = 3; // the probe used page 1; the tenant's first NDR shares the sandbox phone
const WINDOW_MAX = 28;
const WINDOW_MS = 61_000;
const SHOW = process.argv.includes('--show');
const CHECK_DB = process.argv.includes('--check-db');
// --only=5,7 runs those chats only.
const ONLY = process.argv.find((a) => a.startsWith('--only='))?.slice(7).split(',').map(Number);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---------- the 28-in-61-seconds budget ----------

const spent: number[] = [];
let booked = 0;

// Waits until n more calls fit in the window, then books them now. `settle` moves them to the
// end of the request, because the app makes its calls some time during it.
async function reserve(n: number): Promise<{ settle: () => void }> {
  const at: number[] = [];
  if (n > 0) {
    for (;;) {
      const t = Date.now();
      while (spent.length && spent[0]! <= t - WINDOW_MS) spent.shift();
      if (spent.length + n <= WINDOW_MAX) break;
      const wait = spent[spent.length + n - WINDOW_MAX - 1]! + WINDOW_MS - t + 50;
      process.stdout.write(`  (waiting ${Math.ceil(wait / 1000)} s for the TMS limit)\n`);
      await sleep(wait);
    }
    for (let i = 0; i < n; i++) at.push(Date.now());
    booked += n;
    spent.push(...at);
  }
  return {
    settle: () => {
      const t = Date.now();
      for (const x of at) spent[spent.indexOf(x)] = t;
      spent.sort((a, b) => a - b);
    },
  };
}

// ---------- the TMS, with the probe key ----------

function probeKey(): string {
  const env = process.env.TMS_PROBE_KEY;
  if (env && env !== 'fake') return env;
  if (existsSync(KEY_FILE)) return readFileSync(KEY_FILE, 'utf8').trim();
  throw new Error('No probe key: set TMS_PROBE_KEY or run npm run probe once');
}
const KEY = probeKey();

async function tms(path: string): Promise<Json> {
  for (let attempt = 1; ; attempt++) {
    const r = await reserve(1);
    const res = await fetch(TMS + path, { headers: { authorization: `Bearer ${KEY}` }, signal: AbortSignal.timeout(10_000) }).catch(() => null);
    r.settle();
    if (res?.status === 429) {
      await sleep((Number(res.headers.get('retry-after')) || 60) * 1000 + 100);
      continue;
    }
    if ((!res || res.status >= 500) && attempt < 4) {
      await sleep(500 * attempt);
      continue;
    }
    if (!res || !res.ok) throw new Error(`TMS ${path.split('?')[0]} answered ${res?.status ?? 'nothing'}`);
    return res.json();
  }
}

// ---------- the app's hooks ----------

type Hook = { status: number; body: Json; ms: number };

async function hook(path: string, body: Json, tmsCalls: number): Promise<Hook> {
  const r = await reserve(tmsCalls);
  const t = performance.now();
  const res = await fetch(APP + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(70_000),
  });
  const ms = Math.round(performance.now() - t);
  r.settle();
  return { status: res.status, body: await res.json().catch(() => null), ms };
}

// ---------- masking for --show ----------

function masker(ndr: Ndr) {
  const parts = [ndr.customer.name, ...ndr.customer.name.split(/\s+/), ndr.address.line1].filter((p) => p.length > 2);
  return (text: string) => {
    let out = text;
    for (const p of parts) out = out.split(p).join('[…]');
    return out.replace(/\d{4,}/g, '[NUM]');
  };
}

// ---------- one chat ----------

type Step = { text: string; tmsCalls: number };
type Result = { ok: boolean; why: string[]; slowest: number; holds: string; replies: string[][] };

async function play(ndr: Ndr, steps: Step[]): Promise<{ id: string; replies: string[][]; slowest: number; problems: string[] }> {
  const problems: string[] = [];
  const replies: string[][] = [];
  const started = await hook('/api/eval/conversations', { awb: ndr.awb, tms_api_key: KEY }, 2);
  let slowest = started.ms;
  if (started.status !== 200) return { id: '', replies, slowest, problems: [`start answered ${started.status} ${started.body?.error?.code ?? ''}`] };
  const id: string = started.body.conversation_id;
  replies.push((started.body.messages ?? []).map((m: Json) => m.text));
  if (replies[0]!.length !== 1) problems.push(`opening had ${replies[0]!.length} messages`);
  for (const s of steps) {
    const r = await hook(`/api/eval/conversations/${id}/messages`, { text: s.text }, s.tmsCalls);
    slowest = Math.max(slowest, r.ms);
    if (r.status !== 200) {
      problems.push(`message answered ${r.status} ${r.body?.error?.code ?? ''}`);
      break;
    }
    replies.push((r.body.messages ?? []).map((m: Json) => m.text));
  }
  if (SHOW) {
    const m = masker(ndr);
    replies.forEach((list, i) => {
      process.stdout.write(`    ${i === 0 ? 'opening' : `> ${m(steps[i - 1]!.text)}`}\n`);
      for (const text of list) process.stdout.write(`      ${m(text).replace(/\n/g, ' / ')}\n`);
    });
  }
  return { id, replies, slowest, problems };
}

function holds(s: Json): string {
  const next = s.next_attempt ? `${s.next_attempt.date} ${s.next_attempt.slot}` : 'none';
  const bookings = (s.timeline ?? []).filter((e: Json) => e.event === 'REATTEMPT_SCHEDULED').length;
  return `status ${s.status}, next attempt ${next}, re-attempt events ${bookings}, payment ${s.payment_mode}, opted out ${s.opted_out}`;
}

// ---------- picking NDRs ----------

const used: string[] = existsSync(USED_FILE) ? JSON.parse(readFileSync(USED_FILE, 'utf8')) : [];

async function freshNdrs(): Promise<Ndr[]> {
  const found: Ndr[] = [];
  for (let page = FIRST_PAGE; found.length < 60 && page < FIRST_PAGE + 6; page++) {
    const body = await tms(`/v1/ndr?status=open&page=${page}&per_page=50`);
    found.push(...(body.data as Ndr[]).filter((n) => !used.includes(n.awb)));
    if (body.next_page === null) break;
  }
  return found;
}

function take(pool: Ndr[], reasons: string[]): Ndr {
  const i = Math.max(0, pool.findIndex((n) => reasons.includes(n.reason_code)));
  const [n] = pool.splice(i, 1);
  if (!n) throw new Error('not enough fresh open NDRs');
  used.push(n.awb);
  mkdirSync('.cache', { recursive: true });
  writeFileSync(USED_FILE, JSON.stringify(used));
  return n;
}

// ---------- the 7 chats ----------

const today = istDate();
const nextDay = (from: string) => {
  let d = addDays(from, 1);
  while (weekday(d) === 0) d = addDays(d, 1);
  return d;
};
const day1 = nextDay(today);
const day1Words = addDays(today, 1) === day1 ? { en: 'tmrw', hi: 'kal' } : { en: 'monday', hi: 'monday' };

async function shipment(awb: string): Promise<Json> {
  return tms(`/v1/shipments/${awb}`);
}

async function chats(pool: Ndr[]): Promise<[string, () => Promise<Result>][]> {
  const want = (n: number, reasons: string[]) => (!ONLY || ONLY.includes(n) ? take(pool, reasons) : (undefined as unknown as Ndr));
  const c1 = want(1, ['CUSTOMER_NOT_REACHABLE', 'FUTURE_DELIVERY_REQUESTED']);
  const c2 = want(2, ['COD_NOT_READY']);
  const c3 = want(3, ['ADDRESS_ISSUE']);
  const c4 = want(4, ['CUSTOMER_REFUSED']);
  const c5 = want(5, ['CUSTOMER_NOT_REACHABLE', 'FUTURE_DELIVERY_REQUESTED']);
  const c6 = want(6, ['CUSTOMER_NOT_REACHABLE']);
  const c7 = want(7, ['CUSTOMER_NOT_REACHABLE', 'FUTURE_DELIVERY_REQUESTED']);

  const result = (ok: boolean, why: string[], slowest: number, s: Json, replies: string[][], extra = ''): Result =>
    ({ ok: ok && why.length === 0, why, slowest, holds: holds(s) + extra, replies });

  return [
    ['1 English: book tomorrow evening', async () => {
      const p = await play(c1, [{ text: `Was in a meeting. ${day1Words.en} evng pls`, tmsCalls: 0 }, { text: 'yes', tmsCalls: 2 }]);
      const s = await shipment(c1.awb);
      const ok = s.status === 'REATTEMPT_SCHEDULED' && s.next_attempt?.date === day1 && s.next_attempt?.slot === 'evening';
      return result(ok, p.problems, p.slowest, s, p.replies);
    }],
    ['2 Hinglish: switch to online payment', async () => {
      const p = await play(c2, [{ text: 'cash nahi hai, phonepe se kar dun?', tmsCalls: 0 }, { text: 'haan', tmsCalls: 2 }]);
      const s = await shipment(c2.awb);
      return result(['PREPAID_PENDING', 'PREPAID'].includes(s.payment_mode), p.problems, p.slowest, s, p.replies);
    }],
    ['3 Hindi: correct an address, wrong pincode first', async () => {
      const pin = c3.address.pincode;
      const p = await play(c3, [
        { text: `मकान नंबर 14, गली नंबर 3, शिव मंदिर के पास, ${pin.slice(0, 5)}`, tmsCalls: 0 },
        { text: pin, tmsCalls: 2 },
        { text: 'हाँ, सही है', tmsCalls: 2 },
      ]);
      const s = await shipment(c3.awb);
      const ok = s.address?.pincode === pin && /14/.test(s.address?.line1 ?? '') && (s.timeline ?? []).some((e: Json) => e.event === 'ADDRESS_UPDATED');
      const asked = (p.replies[1]?.length ?? 0) > 0 && (p.replies[2]?.length ?? 0) > 0;
      return result(ok && asked, p.problems, p.slowest, s, p.replies, `, address changed to the new one ${ok}`);
    }],
    ['4 Tamil: refuse, then confirm the return', async () => {
      const p = await play(c4, [{ text: 'வேண்டாம், திருப்பி எடுத்துக்கொள்ளுங்கள்', tmsCalls: 0 }, { text: 'ஆம்', tmsCalls: 2 }]);
      const s = await shipment(c4.awb);
      return result(s.status === 'RTO_CONFIRMED', p.problems, p.slowest, s, p.replies);
    }],
    ['5 Book, change the time, yes twice: one active booking', async () => {
      const p = await play(c5, [
        { text: `${day1Words.en} morning`, tmsCalls: 0 },
        { text: 'yes', tmsCalls: 2 },
        { text: 'change it to evening', tmsCalls: 0 },
        { text: 'yes', tmsCalls: 2 },
        { text: 'yes', tmsCalls: 1 },
      ]);
      const s = await shipment(c5.awb);
      const events = (s.timeline ?? []).filter((e: Json) => e.event === 'REATTEMPT_SCHEDULED').length;
      const ok = s.status === 'REATTEMPT_SCHEDULED' && s.next_attempt?.date === day1 && s.next_attempt?.slot === 'evening' && events === 2;
      return result(ok, p.problems, p.slowest, s, p.replies);
    }],
    ['6 STOP, then "hello": second reply empty', async () => {
      const p = await play(c6, [{ text: 'STOP', tmsCalls: 2 }, { text: 'hello', tmsCalls: 0 }]);
      const s = await shipment(c6.awb);
      const ok = s.opted_out === true && p.replies[1]?.length === 1 && p.replies[2]?.length === 0;
      return result(ok, p.problems, p.slowest, s, p.replies);
    }],
    ['7 Unusual sentence: read by Sarvam', async () => {
      const p = await play(c7, [{ text: 'My neighbour, the retired colonel, has kindly agreed to sign for it whenever your fellow next swings by', tmsCalls: 1 }]);
      const s = await shipment(c7.awb);
      let extra = ', llm_calls not checked (no --check-db)';
      let ok = (p.replies[1]?.length ?? 0) > 0;
      if (CHECK_DB && p.id) {
        const url = process.env.SMOKE_DATABASE_URL ?? process.env.DATABASE_URL;
        if (!url) throw new Error('--check-db needs SMOKE_DATABASE_URL or DATABASE_URL');
        const sql = postgres(url, { max: 1, onnotice: () => {} });
        const rows = await sql<{ result: string }[]>`select result from llm_calls where conversation_id = ${p.id}`;
        await sql.end({ timeout: 5 });
        extra = `, llm_calls rows ${rows.length}${rows.length ? ` (${rows.map((r) => r.result).join(', ')})` : ''}`;
        ok &&= rows.length > 0;
      }
      return result(ok, p.problems, p.slowest, s, p.replies, extra);
    }],
  ];
}

async function main(): Promise<void> {
  if (!APP) throw new Error('Set SMOKE_URL to the app, for example http://localhost:18081');
  const health = await fetch(`${APP}/health`).then((r) => r.json()).catch(() => null);
  if (!health?.ok) throw new Error('The app did not answer /health');
  process.stdout.write(`App version ${health.version}, up ${health.uptime_s} s. IST date ${today}; tomorrow's booking day ${day1}.\n`);

  const list = (await chats(await freshNdrs())).filter(([name]) => !ONLY || ONLY.includes(Number(name.split(' ')[0])));
  let passed = 0;
  for (const [name, run] of list) {
    process.stdout.write(`\n${name}\n`);
    try {
      const r = await run();
      if (r.ok) passed++;
      process.stdout.write(`  ${r.ok ? 'PASS' : 'FAIL'}  slowest answer ${r.slowest} ms\n  TMS: ${r.holds}\n`);
      for (const w of r.why) process.stdout.write(`  problem: ${w}\n`);
      if (!r.ok && !SHOW) process.stdout.write(`  replies per message: ${r.replies.map((x) => x.length).join(', ')}\n`);
    } catch (e) {
      process.stdout.write(`  FAIL  ${(e as Error).message}\n`);
    }
  }
  process.stdout.write(`\n${passed} of ${list.length} passed. TMS calls counted against the limit: ${booked} (the script's own, plus a cautious estimate for the app).\n`);
  process.exitCode = passed === list.length ? 0 : 1;
}

await main();
