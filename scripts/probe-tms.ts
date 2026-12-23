// Sandbox checks for day 1 (section 15.7). Saves a masked log to docs/tms-probe-raw.md.
// The answers are written by hand in docs/tms-findings.md.
//
//   npm run probe                 checks 1 to 11, at most 28 calls in any 61 seconds
//   npm run probe -- --repeat     check 1 again with the same key (run it 1 hour later)
//   npm run probe -- --burst      check 13: 31 fast reads, over the limit on purpose
//   npm run probe -- --extra      checks 14 to 16: address after booking, opt-out per phone, key after opt-out
//
// Uses TMS_PROBE_KEY. If that is not set, it creates a tenant named "probe" and keeps
// its key in .cache/probe-key. It never prints a key or a customer's details.
import { readFileSync, writeFileSync, existsSync, mkdirSync, appendFileSync } from 'node:fs';
import { addDays, istDate, now, weekday } from '../src/clock.ts';

const BASE = process.env.TMS_BASE_URL ?? 'https://d2fx6o52qv8n2b.cloudfront.net';
const KEY_FILE = '.cache/probe-key';
const STATE_FILE = '.cache/probe-state.json';
const OUT = 'docs/tms-probe-raw.md';
const WINDOW_MAX = 28;
const WINDOW_MS = 61_000;

type Json = any;
type Res = { status: number; headers: Record<string, string>; body: Json; ms: number };

// ---------- masking ----------

const PII_KEYS = /^(name|customer_name|phone|mobile|line1|line2|landmark|email|address_line)$/i;
const TEST_PINS = new Set(['999999', '100000', '12345', '000000']);

function maskValue(key: string, v: string): string {
  if (PII_KEYS.test(key)) return `[masked, ${v.length} chars]`;
  if (/pincode/i.test(key) && !TEST_PINS.has(v)) return `${v.slice(0, 3)}xxx`;
  return maskNumbers(v);
}

// Phones anywhere, and pincodes inside free text such as timeline details and URLs.
function maskNumbers(text: string): string {
  return text
    .replace(/\b[6-9]\d{9}\b/g, '[PHONE]')
    .replace(/\b[1-9]\d{5}\b/g, (pin) => (TEST_PINS.has(pin) ? pin : `${pin.slice(0, 3)}xxx`));
}

function mask(v: Json, key = ''): Json {
  if (Array.isArray(v)) return v.map((x) => mask(x, key));
  if (v && typeof v === 'object') {
    // The timeline detail of an address change holds the address itself.
    if (v.event === 'ADDRESS_UPDATED') return { at: v.at, event: v.event, detail: '[masked address]' };
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, mask(x, k)]));
  }
  if (typeof v === 'string') return maskValue(key, v);
  return v;
}

// Product names are not personal, but "name" is masked everywhere to stay simple.

// ---------- calls, with a sliding window ----------

let key = '';
const sent: number[] = [];
let callCount = 0;
const lines: string[] = [];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitForWindow(): Promise<void> {
  while (sent.length >= WINDOW_MAX) {
    const oldest = sent[sent.length - WINDOW_MAX]!;
    const wait = oldest + WINDOW_MS - Date.now();
    if (wait <= 0) break;
    process.stdout.write(`  (window full, waiting ${Math.ceil(wait / 1000)} s)\n`);
    await sleep(wait + 50);
  }
}

async function rawCall(method: string, path: string, body?: Json, idem?: string, authKey = key): Promise<Res> {
  const headers: Record<string, string> = { authorization: `Bearer ${authKey}` };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (idem) headers['idempotency-key'] = idem;
  const start = Date.now();
  sent.push(start);
  callCount++;
  try {
    const r = await fetch(BASE + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    const text = await r.text();
    let parsed: Json = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text.slice(0, 500);
    }
    const kept = [...r.headers].filter(([k]) => !/^(x-amz|via|x-cache|date|connection|transfer-encoding)/.test(k));
    return { status: r.status, headers: Object.fromEntries(kept), body: parsed, ms: Date.now() - start };
  } catch (e) {
    return { status: 0, headers: {}, body: `network error: ${(e as Error).name}`, ms: Date.now() - start };
  }
}

function record(label: string, method: string, path: string, body: Json, idem: string | undefined, res: Res): void {
  const head = `- **${maskNumbers(label)}** \`${method} ${maskNumbers(path)}\`${idem ? ` key \`${idem}\`` : ''} → **${res.status}** in ${res.ms} ms`;
  lines.push(head);
  if (body !== undefined) lines.push(`  - sent: \`${JSON.stringify(mask(body))}\``);
  if (Object.keys(res.headers).length) lines.push(`  - headers: \`${JSON.stringify(res.headers)}\``);
  const shown = JSON.stringify(mask(trimRows(res.body)));
  lines.push(`  - got: \`${shown.length > 1500 ? `${shown.slice(0, 1500)} …(cut)` : shown}\``);
  process.stdout.write(`  ${res.status} ${method} ${maskNumbers(path)}${idem ? ` [${idem}]` : ''} ${maskNumbers(label)}\n`);
}

// Long pages show their first two rows only.
function trimRows(body: Json): Json {
  if (!Array.isArray(body?.data) || body.data.length <= 2) return body;
  return { ...body, data: [...body.data.slice(0, 2), `…${body.data.length - 2} more rows`] };
}

// Retries 5xx, network errors and 429 (after Retry-After). Writes keep the same key.
async function call(label: string, method: string, path: string, body?: Json, idem?: string): Promise<Res> {
  for (let attempt = 1; ; attempt++) {
    await waitForWindow();
    const res = await rawCall(method, path, body, idem);
    record(attempt > 1 ? `${label} (try ${attempt})` : label, method, path, body, idem, res);
    if (res.status === 429) {
      const after = Number(res.headers['retry-after'] ?? 60);
      process.stdout.write(`  (429, waiting ${after} s)\n`);
      await sleep((Number.isFinite(after) ? after : 60) * 1000 + 100);
      continue;
    }
    if ((res.status >= 500 || res.status === 0) && attempt < 5) {
      await sleep(400 * 2 ** (attempt - 1));
      continue;
    }
    return res;
  }
}

function section(title: string): void {
  lines.push('', `### ${title}`, '');
  process.stdout.write(`\n${title}\n`);
}

function note(text: string): void {
  lines.push(`  - _${text}_`);
}

// ---------- key and state ----------

async function loadKey(): Promise<string> {
  const env = process.env.TMS_PROBE_KEY;
  if (env && env !== 'fake') return env;
  if (existsSync(KEY_FILE)) return readFileSync(KEY_FILE, 'utf8').trim();
  mkdirSync('.cache', { recursive: true });
  const r = await rawCall('POST', '/v1/sandbox/tenants', { name: 'probe' }, undefined, '');
  const k = r.body?.api_key;
  if (r.status !== 201 || typeof k !== 'string') throw new Error(`could not create a tenant: HTTP ${r.status}`);
  writeFileSync(KEY_FILE, k, { mode: 0o600 });
  process.stdout.write(`Created tenant ${r.body.tenant_id}; key saved in ${KEY_FILE}\n`);
  return k;
}

const shipment = (awb: string) => call(`shipment ${awb}`, 'GET', `/v1/shipments/${awb}`);

function nextValidDays(): { today: string; valid: string[]; sunday: string; tooFar: string; past: string } {
  const today = istDate();
  const valid = [0, 1, 2, 3].map((n) => addDays(today, n)).filter((d) => weekday(d) !== 0);
  let sunday = today;
  while (weekday(sunday) !== 0) sunday = addDays(sunday, 1);
  return { today, valid, sunday, tooFar: addDays(today, 4) === sunday ? addDays(today, 5) : addDays(today, 4), past: addDays(today, -1) };
}

// ---------- checks ----------

async function mainRun(): Promise<void> {
  const run = now().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
  const k = (name: string) => `probe-${run}-${name}`;
  const days = nextValidDays();
  const D = days.valid.find((d) => d !== days.today) ?? days.valid[0]!;
  const D2 = days.valid.filter((d) => d !== days.today)[1] ?? D;

  lines.push(
    '# TMS probe: raw log',
    '',
    `Generated by \`npm run probe\` at ${now().toISOString()} (IST date ${days.today}). Customer names, phones, address lines and landmarks are masked; pincodes show only the first 3 digits.`,
    `Dates used: valid ${days.valid.join(', ')}; Sunday ${days.sunday}; too far ${days.tooFar}; past ${days.past}.`,
  );

  section('Setup: list shape, order, paging');
  const page1 = await call('open NDRs, page 1, 50 per page', 'GET', '/v1/ndr?status=open&page=1&per_page=50');
  const ndrs: Json[] = page1.body?.data ?? [];
  if (ndrs.length < 8) throw new Error('fewer than 8 open NDRs; cannot run the checks');
  const times = ndrs.map((n) => n.attempted_at);
  note(`attempted_at sorted newest first: ${times.every((t, i) => i === 0 || times[i - 1] >= t)}; oldest first: ${times.every((t, i) => i === 0 || times[i - 1] <= t)}`);
  note(`ndr_id order: ${ndrs.slice(0, 3).map((n) => n.ndr_id).join(', ')} …`);
  note(`reason codes on page 1: ${[...new Set(ndrs.map((n) => n.reason_code))].join(', ')}`);
  note(`cities on page 1: ${[...new Set(ndrs.map((n) => n.address?.city))].join(', ')}`);

  section('Check 10: highest per_page, last page');
  for (const per of [100, 200, 1000]) {
    const r = await call(`per_page=${per}`, 'GET', `/v1/ndr?status=open&page=1&per_page=${per}`);
    note(`asked ${per}: per_page echoed ${r.body?.per_page}, rows ${r.body?.data?.length}, next_page ${r.body?.next_page}`);
  }
  const total = Number(page1.body?.total ?? 0);
  const last = Math.max(1, Math.ceil(total / 50));
  const lastPage = await call('last page', 'GET', `/v1/ndr?status=open&page=${last}&per_page=50`);
  note(`last page ${last}: rows ${lastPage.body?.data?.length}, next_page ${JSON.stringify(lastPage.body?.next_page)}`);
  const beyond = await call('page past the end', 'GET', `/v1/ndr?status=open&page=${last + 1}&per_page=50`);
  note(`page ${last + 1}: rows ${beyond.body?.data?.length}, next_page ${JSON.stringify(beyond.body?.next_page)}`);
  const closed = await call('closed NDRs before any write', 'GET', '/v1/ndr?status=closed&page=1&per_page=5');
  note(`closed total before writes: ${closed.body?.total}`);

  // Shipments used below, all from page 1 of this probe tenant.
  const [A, B, C, Dd, E, F, G, H] = ndrs.map((n) => n.awb as string);
  const ownPin = (awb: string) => ndrs.find((n) => n.awb === awb)?.address?.pincode as string;
  const ownCity = (awb: string) => ndrs.find((n) => n.awb === awb)?.address?.city as string;
  const otherCityPin = (awb: string) => ndrs.find((n) => n.address?.city !== ownCity(awb))?.address?.pincode as string;

  section('Check 9: GET /v1/ndr?awb=');
  const one = await call('NDR by AWB', 'GET', `/v1/ndr?awb=${A}`);
  note(`body is ${Array.isArray(one.body?.data) ? `a page with ${one.body.data.length} row(s)` : 'a single record'}`);
  await call('NDR by unknown AWB', 'GET', '/v1/ndr?awb=NOPE000000');

  section('Shapes of errors: unknown shipment, bad key');
  await call('unknown shipment', 'GET', '/v1/shipments/NOPE000000');
  const bad = await rawCall('GET', '/v1/ndr?status=open&page=1&per_page=1', undefined, undefined, 'tms_wrong_key');
  record('wrong key', 'GET', '/v1/ndr?...', undefined, undefined, bad);

  section(`Check 1: same key twice (shipment ${A})`);
  const body1 = { date: D, slot: 'morning', note: 'probe' };
  await shipment(A!);
  const r1 = await call('re-attempt, key k1', 'POST', `/v1/shipments/${A}/reattempt`, body1, k('k1'));
  const r2 = await call('same body, same key k1', 'POST', `/v1/shipments/${A}/reattempt`, body1, k('k1'));
  note(`status ${r1.status} then ${r2.status}; bodies equal: ${JSON.stringify(r1.body) === JSON.stringify(r2.body)}`);
  const afterK1 = await shipment(A!);
  note(`timeline events after k1 twice: ${afterK1.body?.timeline?.map((t: Json) => t.event).join(', ')}`);

  section(`Check 3: same key, different body (shipment ${A})`);
  await call('different body, same key k1', 'POST', `/v1/shipments/${A}/reattempt`, { date: D2, slot: 'afternoon', note: 'probe' }, k('k1'));
  await shipment(A!);

  section(`Check 2: second re-attempt, new key (shipment ${A})`);
  await call('re-attempt, key k2, evening', 'POST', `/v1/shipments/${A}/reattempt`, { date: D, slot: 'evening', note: 'probe' }, k('k2'));
  const afterK2 = await shipment(A!);
  note(`next_attempt now: ${JSON.stringify(afterK2.body?.next_attempt)}`);

  section(`Check 5b: address change after a booking (shipment ${A})`);
  await call('address after booking', 'POST', `/v1/shipments/${A}/address`,
    { line1: 'Probe House 2, Test Road', landmark: 'Near probe park', city: ownCity(A!), pincode: ownPin(A!) }, k('addrA'));
  const afterAddrA = await shipment(A!);
  note(`next_attempt after address: ${JSON.stringify(afterAddrA.body?.next_attempt)}; status ${afterAddrA.body?.status}`);

  section(`Check 4a: RTO after a re-attempt (shipment ${B})`);
  await call('re-attempt', 'POST', `/v1/shipments/${B}/reattempt`, body1, k('rB'));
  await call('RTO', 'POST', `/v1/shipments/${B}/rto`, { reason: 'probe: customer refused' }, k('rtoB'));
  await shipment(B!);
  const closedOne = await call('NDR by AWB after RTO (closed?)', 'GET', `/v1/ndr?awb=${B}`);
  note(`rows ${closedOne.body?.data?.length}; status ${closedOne.body?.data?.[0]?.status}`);

  section(`Check 4b: re-attempt after RTO (shipment ${C})`);
  await call('RTO', 'POST', `/v1/shipments/${C}/rto`, { reason: 'probe: customer refused' }, k('rtoC'));
  await call('re-attempt after RTO', 'POST', `/v1/shipments/${C}/reattempt`, body1, k('rC'));
  await call('second RTO, new key', 'POST', `/v1/shipments/${C}/rto`, { reason: 'probe again' }, k('rtoC2'));
  await shipment(C!);

  section(`Check 5a: address twice (shipment ${Dd})`);
  await call('address 1', 'POST', `/v1/shipments/${Dd}/address`,
    { line1: 'Probe House 3, Test Road', landmark: 'Near probe gate', city: ownCity(Dd!), pincode: ownPin(Dd!) }, k('addrD1'));
  await call('address 2, new key', 'POST', `/v1/shipments/${Dd}/address`,
    { line1: 'Probe House 4, Other Road', landmark: 'Opposite probe shop', city: ownCity(Dd!), pincode: ownPin(Dd!) }, k('addrD2'));
  await shipment(Dd!);

  section(`Check 7: error bodies (shipment ${E})`);
  await call(`Sunday ${days.sunday}`, 'POST', `/v1/shipments/${E}/reattempt`, { date: days.sunday, slot: 'morning', note: 'probe' }, k('sun'));
  await call(`too far ${days.tooFar}`, 'POST', `/v1/shipments/${E}/reattempt`, { date: days.tooFar, slot: 'morning', note: 'probe' }, k('far'));
  await call(`past ${days.past}`, 'POST', `/v1/shipments/${E}/reattempt`, { date: days.past, slot: 'morning', note: 'probe' }, k('past'));
  await call('slot "night"', 'POST', `/v1/shipments/${E}/reattempt`, { date: D, slot: 'night', note: 'probe' }, k('night'));
  await call(`today ${days.today}, morning, sent at ${now().toISOString().slice(11, 16)} UTC`, 'POST', `/v1/shipments/${H}/reattempt`, { date: days.today, slot: 'morning', note: 'probe' }, k('today'));
  await call('no idempotency key', 'POST', `/v1/shipments/${E}/reattempt`, { date: D, slot: 'morning', note: 'probe' });
  const served = await call('pincode of the shipment', 'GET', `/v1/pincodes/${ownPin(E!)}`);
  let unserved = '';
  for (const pin of ['999999', '100000']) {
    const r = await call(`pincode ${pin}`, 'GET', `/v1/pincodes/${pin}`);
    if (!unserved && r.status === 200 && JSON.stringify(r.body).includes('false')) unserved = pin;
  }
  await call('pincode 12345 (5 digits)', 'GET', '/v1/pincodes/12345');
  note(`own pincode answer: ${JSON.stringify(mask(served.body))}`);
  await call('address, 5-digit pincode', 'POST', `/v1/shipments/${E}/address`,
    { line1: 'Probe House 5', landmark: 'x', city: ownCity(E!), pincode: '12345' }, k('pin5'));
  await call(`address, unserved pincode ${unserved || '999999'}`, 'POST', `/v1/shipments/${E}/address`,
    { line1: 'Probe House 6', landmark: 'x', city: ownCity(E!), pincode: unserved || '999999' }, k('pinU'));
  await call('address, pincode of another city', 'POST', `/v1/shipments/${E}/address`,
    { line1: 'Probe House 7', landmark: 'x', city: ownCity(E!), pincode: otherCityPin(E!) }, k('pinO'));
  await shipment(E!);

  section(`Check 8: empty landmark (shipment ${F})`);
  await call('address, landmark ""', 'POST', `/v1/shipments/${F}/address`,
    { line1: 'Probe House 8', landmark: '', city: ownCity(F!), pincode: ownPin(F!) }, k('lmEmpty'));
  await call('address, no landmark field', 'POST', `/v1/shipments/${F}/address`,
    { line1: 'Probe House 9', city: ownCity(F!), pincode: ownPin(F!) }, k('lmNone'));
  await shipment(F!);

  section(`Payment mode and opt-out (shipment ${G})`);
  await call('payment-mode prepaid', 'POST', `/v1/shipments/${G}/payment-mode`, { mode: 'prepaid' }, k('pay'));
  await call('opt-out', 'POST', `/v1/shipments/${G}/opt-out`, {}, k('opt'));
  await call('opt-out again, same key', 'POST', `/v1/shipments/${G}/opt-out`, {}, k('opt'));
  await call('re-attempt after opt-out', 'POST', `/v1/shipments/${G}/reattempt`, body1, k('rG'));
  await shipment(G!);

  section('Check 11: POST /v1/sandbox/ndr');
  const reason = ndrs[0]!.reason_code as string;
  const s1 = await call('create, language hi', 'POST', '/v1/sandbox/ndr', { reason_code: reason, language: 'hi', customer_name: 'Probe Tester' }, k('sb1'));
  await call('create again, same key', 'POST', '/v1/sandbox/ndr', { reason_code: reason, language: 'hi', customer_name: 'Probe Tester' }, k('sb1'));
  await call('create, language null', 'POST', '/v1/sandbox/ndr', { reason_code: reason, language: null, customer_name: 'Probe Tester' }, k('sb2'));
  await call('create, unknown reason', 'POST', '/v1/sandbox/ndr', { reason_code: 'NOT_A_REASON', language: 'en', customer_name: 'Probe Tester' }, k('sb3'));
  const newAwb = s1.body?.awb ?? s1.body?.ndr?.awb ?? s1.body?.data?.awb;
  if (newAwb) {
    await call('new NDR by AWB', 'GET', `/v1/ndr?awb=${newAwb}`);
    await shipment(newAwb);
  }
  const closedAfter = await call('closed NDRs after the writes', 'GET', '/v1/ndr?status=closed&page=1&per_page=50');
  note(`closed total after writes: ${closedAfter.body?.total}; AWBs: ${(closedAfter.body?.data ?? []).map((n: Json) => n.awb).join(', ')}`);

  writeFileSync(STATE_FILE, JSON.stringify({ awb: A, body: body1, key: k('k1'), at: now().toISOString() }));
  lines.push('', `Total calls: ${callCount}.`);
}

async function repeatRun(): Promise<void> {
  const state = JSON.parse(readFileSync(STATE_FILE, 'utf8'));
  const minutes = Math.round((now().getTime() - Date.parse(state.at)) / 60_000);
  lines.push('', `## Check 1 again, ${minutes} minutes later (${now().toISOString()})`, '');
  await call('same body, same key k1', 'POST', `/v1/shipments/${state.awb}/reattempt`, state.body, state.key);
  await shipment(state.awb);
}

async function burstRun(): Promise<void> {
  lines.push('', `## Check 13: 31 fast reads (${now().toISOString()})`, '');
  const results: { i: number; status: number; at: number; retryAfter?: string }[] = [];
  const t0 = Date.now();
  for (let i = 1; i <= 31; i++) {
    const r = await rawCall('GET', '/v1/ndr?status=open&page=1&per_page=1');
    results.push({ i, status: r.status, at: Date.now() - t0, retryAfter: r.headers['retry-after'] });
    if (r.status === 429) record(`read ${i}`, 'GET', '/v1/ndr?status=open&page=1&per_page=1', undefined, undefined, r);
  }
  lines.push(`- statuses: ${results.map((r) => r.status).join(' ')}`);
  const first429 = results.find((r) => r.status === 429);
  if (!first429) return;
  // Does the window slide? Retry once a second until a call gets through.
  for (let s = 1; s <= 75; s++) {
    await sleep(1000);
    const r = await rawCall('GET', '/v1/ndr?status=open&page=1&per_page=1');
    if (r.status !== 429) {
      lines.push(`- first success ${Date.now() - t0} ms after the burst started (first 429 at ${first429.at} ms, Retry-After ${first429.retryAfter})`);
      break;
    }
  }
}

// Questions asked on 23 December after the first runs. Uses fresh sandbox NDRs.
async function extraRun(): Promise<void> {
  const run = now().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
  const k = (name: string) => `probe-${run}-${name}`;
  const days = nextValidDays();
  const D = days.valid.find((d) => d !== days.today) ?? days.valid[0]!;
  lines.push('', `## Checks 14 to 16 (${now().toISOString()})`, '');

  section('Three fresh sandbox NDRs');
  const made: Json[] = [];
  for (const name of ['x1', 'x2', 'x3']) {
    const r = await call(`create ${name}`, 'POST', '/v1/sandbox/ndr', { reason_code: 'CUSTOMER_NOT_REACHABLE', language: 'en', customer_name: 'Probe Tester' }, k(name));
    made.push(r.body);
  }
  const [s1, s2, s3] = made.map((n) => n.awb as string);
  const phones = made.map((n) => n.customer?.phone as string);
  const seed = await call('first seeded NDR, to compare its phone', 'GET', '/v1/ndr?awb=DLVC28D100000');
  const seedPhone = seed.body?.data?.[0]?.customer?.phone as string | undefined;
  note(`same phone on all three new NDRs: ${phones.every((p) => p === phones[0])}; same as the first seeded NDR: ${phones[0] === seedPhone}`);

  section(`Check 14: address change after a booking (shipment ${s3})`);
  const booking = { date: D, slot: 'morning', note: 'probe' };
  await call('re-attempt, key kc', 'POST', `/v1/shipments/${s3}/reattempt`, booking, k('kc'));
  await call('address after booking', 'POST', `/v1/shipments/${s3}/address`,
    { line1: 'Probe House 10, Test Road', landmark: 'Near probe park', city: made[2].address.city, pincode: made[2].address.pincode }, k('addr3'));
  const after14 = await shipment(s3!);
  note(`after the address change: status ${after14.body?.status}, next_attempt ${JSON.stringify(after14.body?.next_attempt)}`);

  section(`Check 15: opt-out on ${s1}; does it block ${s2}, same phone: ${phones[0] === phones[1]}?`);
  await call(`opt-out ${s1}`, 'POST', `/v1/shipments/${s1}/opt-out`, {}, k('opt1'));
  const other = await call(`re-attempt on ${s2}, new key`, 'POST', `/v1/shipments/${s2}/reattempt`, booking, k('r2'));
  const s2After = await shipment(s2!);
  note(`write on the other AWB: ${other.status}; its opted_out: ${s2After.body?.opted_out}`);
  const seedAfter = await shipment('DLVC28D100000');
  note(`first seeded shipment opted_out after this: ${seedAfter.body?.opted_out}`);

  section(`Check 16: booking saved, then opt-out, then the same key again (shipment ${s3})`);
  await call(`opt-out ${s3}`, 'POST', `/v1/shipments/${s3}/opt-out`, {}, k('opt3'));
  const again = await call('re-attempt again, same key kc, same body', 'POST', `/v1/shipments/${s3}/reattempt`, booking, k('kc'));
  note(`answer: ${again.status}, replay header: ${again.headers['idempotent-replay'] ?? 'none'}`);
  const fresh = await call('re-attempt, new key', 'POST', `/v1/shipments/${s3}/reattempt`, booking, k('kc2'));
  note(`same request with a new key: ${fresh.status}`);
  await shipment(s3!);
  lines.push('', `Total calls: ${callCount}.`);
}

async function main(): Promise<void> {
  key = await loadKey();
  mkdirSync('docs', { recursive: true });
  if (process.argv.includes('--repeat')) await repeatRun();
  else if (process.argv.includes('--burst')) await burstRun();
  else if (process.argv.includes('--extra')) await extraRun();
  else await mainRun();
  if (['--repeat', '--burst', '--extra'].some((f) => process.argv.includes(f))) appendFileSync(OUT, `${lines.join('\n')}\n`);
  else writeFileSync(OUT, `${lines.join('\n')}\n`);
  process.stdout.write(`\n${callCount} calls. Masked log in ${OUT}\n`);
}

main().catch((e: unknown) => {
  process.stderr.write(`probe failed: ${(e as Error).message}\n`);
  process.exit(1);
});
