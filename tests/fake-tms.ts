// A TMS with switchable faults (section 15.2). It copies what the real sandbox does
// (docs/tms-findings.md), keeps everything in memory and counts every request.
// Use `fake.fetch` in place of the global fetch.
import { addDays, istDate, now, weekday } from '../src/clock.ts';

type Json = Record<string, any>;
type WriteKind = 'reattempt' | 'address' | 'payment-mode' | 'rto' | 'opt-out';

export type FakeShipment = {
  awb: string;
  brand: string;
  status: 'NDR' | 'REATTEMPT_SCHEDULED' | 'RTO_CONFIRMED';
  payment_mode: string;
  cod_amount: number;
  address: { line1: string; landmark?: string | null; city: string; pincode: string };
  next_attempt: { date: string; slot: string } | null;
  opted_out: boolean;
  payment_link: string | null;
  timeline: { at: string; event: string; detail: string }[];
};

type FakeNdr = {
  ndr_id: string;
  awb: string;
  brand: string;
  reason_code: string;
  courier_remark: string;
  attempt_no: number;
  attempted_at: string;
  payment_mode: string;
  cod_amount: number;
  customer: { name: string; phone: string; preferred_language: string | null };
  address: { line1: string; city: string; pincode: string };
  items: { sku: string; name: string; qty: number }[];
  open: boolean;
};

type Tenant = { shipments: Map<string, FakeShipment>; ndrs: FakeNdr[]; replies: Map<string, { status: number; body: Json }> };

export type RequestLog = { at: number; key: string; method: string; path: string; idem: string | null; status: number | 'dropped' | 'hung' };

type Fault =
  | { type: 'lose_response'; n: number; kind?: WriteKind }
  | { type: 'lose_with_500'; n: number; kind?: WriteKind }
  | { type: 'fail_before'; n: number; kind?: WriteKind | 'read' }
  | { type: 'hang'; ms: number; n: number; kind?: WriteKind }
  | { type: 'rate_limit'; seconds: number; n: number }
  | { type: 'late'; ms: number; n: number; kind?: WriteKind }
  | { type: 'refuse'; n: number }
  | { type: 'reject'; n: number; kind: WriteKind; code: string };

const CITY_PINS: Record<string, string> = {
  Mumbai: '400001', Delhi: '110001', Bengaluru: '560001', Pune: '411001', Chennai: '600001',
  Hyderabad: '500001', Jaipur: '302001', Lucknow: '226001', Patna: '800001', Coimbatore: '641001',
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class FakeTms {
  readonly requests: RequestLog[] = [];
  readonly limitBreaks: string[] = [];
  unservedPincodes = new Set(['999999', '100000']);
  private tenants = new Map<string, Tenant>();
  private faults: Fault[] = [];
  private keysIgnored = false;
  private writeCount = 0;
  // Called before each write is handled, with its number (1, 2, ...). May be async.
  onWrite: ((n: number, kind: WriteKind) => void | Promise<void>) | undefined;
  // Called before each read is handled.
  onRead: (() => void) | undefined;
  // false, as the sandbox does (docs/tms-findings.md, check 16): after an opt-out a repeated key
  // still gets its saved answer. true: even a repeated key gets 409; only for R19's "match" branch.
  optOutBeforeReplay = false;
  private counter = 0;
  // How POST /v1/sandbox/ndr fails until this is null again, as it did on 26 December (docs/tms-findings.md).
  createFails: number | 'network' | 'hang' | null = null;

  readonly baseUrl = 'https://tms.test';

  // ---------- setup ----------

  addTenant(key: string): void {
    this.tenants.set(key, { shipments: new Map(), ndrs: [], replies: new Map() });
  }

  // The TMS stops accepting this key: 401 from now on.
  dropTenant(key: string): void {
    this.tenants.delete(key);
  }

  addNdr(key: string, o: Partial<{ awb: string; brand: string; reason: string; city: string; pincode: string; language: string | null; cod: number; remark: string; name: string; phone: string }> = {}): FakeNdr {
    const t = this.tenant(key)!;
    const n = ++this.counter;
    const city = o.city ?? 'Mumbai';
    const ndr: FakeNdr = {
      ndr_id: `NDRFAKE${String(n).padStart(5, '0')}`,
      awb: o.awb ?? `DLVFAKE${String(100000 + n)}`,
      brand: o.brand ?? 'boAt',
      reason_code: o.reason ?? 'CUSTOMER_NOT_REACHABLE',
      courier_remark: o.remark ?? 'Phone switched off, no answer at door',
      attempt_no: 1,
      attempted_at: new Date(now().getTime() - n * 60_000).toISOString(),
      payment_mode: 'COD',
      cod_amount: o.cod ?? 499,
      customer: { name: o.name ?? 'Test Customer', phone: o.phone ?? `90000${String(n).padStart(5, '0')}`, preferred_language: o.language ?? null },
      address: { line1: 'Flat 1, Test Road', city, pincode: o.pincode ?? CITY_PINS[city] ?? '400001' },
      items: [{ sku: 'SKU1', name: 'Earbuds', qty: 1 }],
      open: true,
    };
    t.ndrs.push(ndr);
    t.shipments.set(ndr.awb, {
      awb: ndr.awb, brand: ndr.brand, status: 'NDR', payment_mode: 'COD', cod_amount: ndr.cod_amount,
      address: { ...ndr.address }, next_attempt: null, opted_out: false, payment_link: null,
      timeline: [{ at: ndr.attempted_at, event: 'DELIVERY_FAILED', detail: ndr.reason_code }],
    });
    return ndr;
  }

  // The NDR is closed in the TMS, for example because a person already arranged the delivery.
  closeNdr(key: string, awb: string): void {
    for (const n of this.tenant(key)!.ndrs) if (n.awb === awb) n.open = false;
  }

  // The customer opted out through some other way.
  optOut(key: string, awb: string): void {
    const s = this.shipment(key, awb)!;
    s.opted_out = true;
    s.timeline.push({ at: now().toISOString(), event: 'CUSTOMER_OPTED_OUT', detail: '' });
  }

  shipment(key: string, awb: string): FakeShipment | undefined {
    return this.tenant(key)?.shipments.get(awb);
  }

  // The TMS answers 401 to these keys, and forgets nothing: take a key out and it works again.
  readonly rejectedKeys = new Set<string>();

  // Requests for one path ending, e.g. writesTo('reattempt').
  writesTo(kind: WriteKind): RequestLog[] {
    return this.requests.filter((r) => r.method === 'POST' && r.path.endsWith(`/${kind}`));
  }

  // ---------- faults ----------

  loseResponse(n: number, kind?: WriteKind) { this.faults.push({ type: 'lose_response', n, kind }); }
  loseWith500(n: number, kind?: WriteKind) { this.faults.push({ type: 'lose_with_500', n, kind }); }
  failBefore(n: number, kind?: WriteKind | 'read') { this.faults.push({ type: 'fail_before', n, kind }); }
  hang(ms: number, n = 1, kind?: WriteKind) { this.faults.push({ type: 'hang', ms, n, kind }); }
  rateLimit(seconds: number, n = 1) { this.faults.push({ type: 'rate_limit', seconds, n }); }
  late(ms: number, n = 1, kind?: WriteKind) { this.faults.push({ type: 'late', ms, n, kind }); }
  refuse(n: number) { this.faults.push({ type: 'refuse', n }); }
  // The TMS refuses the next n writes of this kind with 422 and this code, without saving them.
  reject(kind: WriteKind, code: string, n = 1) { this.faults.push({ type: 'reject', n, kind, code }); }
  ignoreKeys() { this.keysIgnored = true; }
  clearFaults() { this.faults = []; }

  private takeFault(write: WriteKind | null): Fault | undefined {
    const i = this.faults.findIndex((f) => {
      if (f.type === 'hang') return f.kind === undefined || f.kind === write;
      if (f.type === 'rate_limit' || f.type === 'refuse') return true;
      if (f.type === 'reject') return f.kind === write;
      if (f.type === 'fail_before') return f.kind === undefined || f.kind === (write ?? 'read');
      return write !== null && (f.kind === undefined || f.kind === write);
    });
    if (i < 0) return undefined;
    const f = this.faults[i]!;
    f.n -= 1;
    if (f.n <= 0) this.faults.splice(i, 1);
    return f;
  }

  // ---------- strict_limit: always on ----------

  private checkLimit(key: string, at: number): void {
    const inWindow = this.requests.filter((r) => r.key === key && r.at > at - 60_000 && r.at <= at);
    if (inWindow.length > 30) this.limitBreaks.push(`${inWindow.length} calls in 60 s at ${new Date(at).toISOString()}`);
  }

  // Most calls for one key in any 60-second window.
  maxInAnyMinute(key?: string): number {
    const times = this.requests.filter((r) => !key || r.key === key).map((r) => r.at).sort((a, b) => a - b);
    let best = 0;
    for (let i = 0, j = 0; i < times.length; i++) {
      while (times[i]! - times[j]! >= 60_000) j++;
      best = Math.max(best, i - j + 1);
    }
    return best;
  }

  // ---------- fetch ----------

  fetch = async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(String(input));
    const method = (init.method ?? 'GET').toUpperCase();
    const headers = new Headers(init.headers);
    const key = (headers.get('authorization') ?? '').replace(/^Bearer /, '');
    const idem = headers.get('idempotency-key');
    const path = url.pathname + url.search;
    const write = method === 'POST' ? writeKind(url.pathname) : null;
    const at = now().getTime();
    const log: RequestLog = { at, key, method, path, idem, status: 0 };
    this.requests.push(log);
    this.checkLimit(key, at);

    const signal = init.signal ?? undefined;
    const aborted = new Promise<never>((_, reject) => {
      if (signal?.aborted) reject(signal.reason);
      signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
    aborted.catch(() => {});
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    const run = () => this.handle(key, method, url, body, idem);

    if (this.createFails !== null && method === 'POST' && url.pathname === '/v1/sandbox/ndr') {
      if (this.createFails === 'hang') {
        log.status = 'hung';
        return aborted;
      }
      if (this.createFails === 'network') {
        log.status = 'dropped';
        throw new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } });
      }
      return this.reply(log, this.createFails, { error: { code: this.createFails >= 500 ? 'INTERNAL' : 'REFUSED', message: 'Unexpected error' } });
    }
    if (write) await this.onWrite?.(++this.writeCount, write);
    else this.onRead?.();
    const fault = this.takeFault(write);
    if (fault?.type === 'refuse') {
      log.status = 'dropped';
      throw new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } });
    }
    if (fault?.type === 'reject') return this.reply(log, 422, { error: { code: fault.code, message: 'Rejected by test' } });
    if (fault?.type === 'rate_limit') return this.reply(log, 429, { error: { code: 'RATE_LIMITED', message: 'Too many requests' } }, { 'retry-after': String(fault.seconds) });
    if (fault?.type === 'fail_before') return this.reply(log, 500, { error: { code: 'INTERNAL', message: 'Internal error' } });
    if (fault?.type === 'lose_response') {
      run();
      log.status = 'dropped';
      throw new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } });
    }
    if (fault?.type === 'lose_with_500') {
      run();
      return this.reply(log, 500, { error: { code: 'INTERNAL', message: 'Internal error' } });
    }
    if (fault?.type === 'late') {
      log.status = 'hung';
      setTimeout(run, fault.ms);
      return aborted;
    }
    if (fault?.type === 'hang') {
      log.status = 'hung';
      const answer = sleep(fault.ms).then(() => run());
      const res = await Promise.race([answer, aborted]);
      return this.reply(log, res.status, res.body, res.headers);
    }
    const res = run();
    return this.reply(log, res.status, res.body, res.headers);
  };

  private reply(log: RequestLog, status: number, body: Json, headers: Record<string, string> = {}): Response {
    log.status = status;
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
  }

  private tenant(key: string): Tenant | undefined {
    return this.tenants.get(key);
  }

  // ---------- the API, as the sandbox behaves ----------

  private handle(key: string, method: string, url: URL, body: Json | undefined, idem: string | null): { status: number; body: Json; headers?: Record<string, string> } {
    const t = this.tenant(key);
    if (!t || this.rejectedKeys.has(key)) return err(401, 'UNAUTHORIZED', 'Missing or invalid API key');
    const p = url.pathname;

    if (method === 'GET' && p === '/v1/ndr') return this.listNdrs(t, url.searchParams);
    if (method === 'GET' && p.startsWith('/v1/pincodes/')) {
      const pin = p.split('/')[3]!;
      const valid = /^[1-9]\d{5}$/.test(pin);
      return ok({ pincode: pin, valid, serviceable: valid && !this.unservedPincodes.has(pin) });
    }
    if (method === 'POST' && p === '/v1/webhooks') return { status: 201, body: { url: body?.url, events: ['ndr.created'] } };
    if (method === 'POST' && p === '/v1/sandbox/ndr') {
      const ndr = this.addNdr(key, { reason: body?.reason_code, language: body?.language ?? null, brand: 'Wakefit', name: body?.customer_name });
      return { status: 201, body: publicNdr(ndr) };
    }

    const m = p.match(/^\/v1\/shipments\/([^/]+)(?:\/([a-z-]+))?$/);
    if (!m) return err(404, 'NOT_FOUND', 'No such route');
    const s = t.shipments.get(m[1]!);
    if (!s) return err(404, 'NOT_FOUND', 'No such shipment');
    if (method === 'GET' && !m[2]) return ok({ ...shipmentView(s), brand: s.brand, cod_amount: s.cod_amount, timeline: s.timeline });

    if (method !== 'POST' || !m[2]) return err(404, 'NOT_FOUND', 'No such route');
    if (this.optOutBeforeReplay && s.opted_out && m[2] !== 'opt-out') return err(409, 'OPTED_OUT', 'Customer opted out of messages');
    if (idem && !this.keysIgnored) {
      const saved = t.replies.get(idem);
      if (saved) return { status: saved.status, body: saved.body, headers: { 'idempotent-replay': 'true' } };
    }
    const result = this.applyWrite(t, s, m[2] as WriteKind, body ?? {});
    if (idem && result.status < 500) t.replies.set(idem, result);
    return result;
  }

  private applyWrite(t: Tenant, s: FakeShipment, kind: WriteKind, body: Json): { status: number; body: Json } {
    if (s.opted_out && kind !== 'opt-out') return err(409, 'OPTED_OUT', 'Customer opted out of messages');
    const at = now().toISOString();
    const closeNdr = () => t.ndrs.filter((n) => n.awb === s.awb).forEach((n) => (n.open = false));

    if (kind === 'reattempt') {
      const today = istDate();
      const last = addDays(today, 3);
      if (typeof body.date !== 'string' || body.date < today || body.date > last || weekday(body.date) === 0) {
        return err(422, 'BAD_DATE', `date must be between ${today} and ${last}`);
      }
      if (!['morning', 'afternoon', 'evening'].includes(body.slot)) return err(422, 'BAD_SLOT', 'slot must be morning, afternoon or evening');
      s.next_attempt = { date: body.date, slot: body.slot };
      s.status = 'REATTEMPT_SCHEDULED';
      s.timeline.push({ at, event: 'REATTEMPT_SCHEDULED', detail: `${body.date} ${body.slot}: ${body.note ?? ''}` });
      closeNdr();
    } else if (kind === 'address') {
      if (!/^\d{6}$/.test(String(body.pincode ?? ''))) return err(422, 'BAD_PINCODE', 'pincode must be 6 digits');
      if (this.unservedPincodes.has(body.pincode)) return err(422, 'NOT_SERVICEABLE', 'We do not deliver to this pincode');
      s.address = { line1: body.line1, landmark: body.landmark ? body.landmark : null, city: body.city ?? s.address.city, pincode: body.pincode };
      s.timeline.push({ at, event: 'ADDRESS_UPDATED', detail: `${body.line1}, ${body.pincode}` });
    } else if (kind === 'payment-mode') {
      s.payment_mode = 'PREPAID_PENDING';
      s.payment_link = `https://pay.dellivery.example/${s.awb}`;
      s.timeline.push({ at, event: 'PAYMENT_LINK_SENT', detail: s.payment_link });
    } else if (kind === 'rto') {
      s.status = 'RTO_CONFIRMED';
      s.timeline.push({ at, event: 'RTO_CONFIRMED', detail: String(body.reason ?? '') });
      closeNdr();
    } else if (kind === 'opt-out') {
      s.opted_out = true;
      s.timeline.push({ at, event: 'CUSTOMER_OPTED_OUT', detail: '' });
    }
    return ok(shipmentView(s));
  }

  private listNdrs(t: Tenant, q: URLSearchParams): { status: number; body: Json } {
    const awb = q.get('awb');
    if (awb) {
      const rows = t.ndrs.filter((n) => n.awb === awb).map((n) => ({ ...publicNdr(n), status: n.open ? 'open' : 'closed' }));
      return ok({ data: rows.slice(0, 1), page: 1, per_page: 1, total: rows.length, next_page: null });
    }
    const wanted = q.get('status') ?? 'open';
    const rows = t.ndrs.filter((n) => (wanted === 'open' ? n.open : !n.open));
    const perPage = Math.min(50, Math.max(1, Number(q.get('per_page') ?? 50)));
    const page = Math.max(1, Number(q.get('page') ?? 1));
    const data = rows.slice((page - 1) * perPage, page * perPage).map(publicNdr);
    const next = page * perPage < rows.length ? page + 1 : null;
    return ok({ data, page, per_page: perPage, total: rows.length, next_page: next });
  }
}

function writeKind(path: string): WriteKind | null {
  const m = path.match(/\/(reattempt|address|payment-mode|rto|opt-out)$/);
  return (m?.[1] as WriteKind) ?? null;
}

function ok(body: Json) {
  return { status: 200, body };
}

function err(status: number, code: string, message: string) {
  return { status, body: { error: { code, message } } };
}

function shipmentView(s: FakeShipment): Json {
  return {
    awb: s.awb, status: s.status, next_attempt: s.next_attempt, address: s.address,
    payment_mode: s.payment_mode, payment_link: s.payment_link, opted_out: s.opted_out,
  };
}

function publicNdr(n: FakeNdr): Json {
  const { open: _open, ...rest } = n;
  return rest;
}
