// The only place that calls the TMS (section 2.3). Every call waits for the key's limiter.
// Reads retry by themselves. Writes make exactly one attempt and report what happened;
// the write service (src/write/service.ts) decides what to do next, always with the same key.
import type { z } from 'zod';
import { now } from '../clock.ts';
import { DeadlineError, type Limiter, type Priority } from './limiter.ts';
import * as S from './schemas.ts';

export type TmsTenant = {
  apiKey: string;
  limiter: Limiter;
  onKeyRejected?: (status: number) => void;
  // The last time the TMS refused this key, for the console's red banner.
  rejectedAt?: number;
};

export type CallOptions = {
  priority: Priority;
  // A read has its answer or an error by then. A write is sent by then, and may take the timeout on top.
  deadlineAt?: number;
  // Runs after the limiter lets the call go and just before it is sent. Returning false cancels
  // the call; the write service uses it to renew its shipment lease (section 4.6).
  beforeSend?: () => Promise<boolean>;
};

export type WriteKind = 'reattempt' | 'address' | 'prepaid' | 'rto' | 'opt_out';

const WRITE_PATH: Record<WriteKind, string> = {
  reattempt: 'reattempt',
  address: 'address',
  prepaid: 'payment-mode',
  rto: 'rto',
  opt_out: 'opt-out',
};

export type WriteResult =
  | { outcome: 'ok'; shipment: S.Shipment; replay: boolean }
  // 400, 404, 422: the TMS looked at it and said no.
  | { outcome: 'rejected'; status: number; code: string }
  // 409: the TMS refused because of the shipment's state, e.g. OPTED_OUT.
  | { outcome: 'conflict'; status: number; code: string }
  // It may or may not have been applied: timeout, dropped connection, 5xx, unreadable 2xx.
  | { outcome: 'unclear'; status?: number; error: 'timeout' | 'network' | 'server' | 'bad_shape' | 'unexpected' }
  // It was certainly not applied.
  | { outcome: 'not_sent'; reason: 'rate_limited' | 'refused' | 'deadline' | 'lease_lost'; retryAfterMs?: number }
  | { outcome: 'key_rejected'; status: number };

export type ErrorKind = 'key_rejected' | 'not_found' | 'rejected' | 'unavailable' | 'bad_shape' | 'deadline' | 'lease_lost';

export class TmsError extends Error {
  readonly kind: ErrorKind;
  readonly status?: number;
  readonly code?: string;

  constructor(kind: ErrorKind, message: string, status?: number, code?: string) {
    super(message);
    this.kind = kind;
    this.status = status;
    this.code = code;
  }
}

const READ_TRIES = 5;
const READ_WAITS_MS = [400, 800, 1600, 3000];
const MAX_429_PAUSES = 5;
const PAGE_SIZE = 50;

type Sent =
  | { kind: 'response'; status: number; headers: Headers; json: unknown }
  | { kind: 'timeout' }
  | { kind: 'refused' }
  | { kind: 'network' };

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const jitter = (ms: number) => Math.round(ms * (0.7 + Math.random() * 0.6));

function retryAfterMs(headers: Headers): number {
  const s = Number(headers.get('retry-after'));
  return Number.isFinite(s) && s > 0 ? s * 1000 : 60_000;
}

function errorCode(json: unknown): string {
  const parsed = S.ErrorBody.safeParse(json);
  return parsed.success ? parsed.data.error.code : 'UNKNOWN';
}

function badFields(error: z.ZodError): string {
  return [...new Set(error.issues.map((i) => i.path.join('.') || '(root)'))].join(', ');
}

export function createTmsClient(cfg: { baseUrl: string; timeoutMs: number; fetch?: typeof fetch }) {
  const doFetch = cfg.fetch ?? fetch;

  async function send(tenant: TmsTenant, method: 'GET' | 'POST', path: string, body?: unknown, idemKey?: string, timeoutMs = cfg.timeoutMs): Promise<Sent> {
    const headers: Record<string, string> = { authorization: `Bearer ${tenant.apiKey}` };
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (idemKey) headers['idempotency-key'] = idemKey;
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(new Error('timeout')), timeoutMs);
    try {
      const res = await doFetch(cfg.baseUrl + path, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: abort.signal,
      });
      const text = await res.text();
      let json: unknown = undefined;
      try {
        json = text ? JSON.parse(text) : undefined;
      } catch {
        json = undefined;
      }
      return { kind: 'response', status: res.status, headers: res.headers, json };
    } catch (e) {
      if (abort.signal.aborted) return { kind: 'timeout' };
      const code = (e as { cause?: { code?: string } }).cause?.code;
      return code === 'ECONNREFUSED' ? { kind: 'refused' } : { kind: 'network' };
    } finally {
      clearTimeout(timer);
    }
  }

  async function waitTurn(tenant: TmsTenant, opts: CallOptions): Promise<void> {
    try {
      await tenant.limiter.acquire(opts.priority, opts.deadlineAt);
    } catch (e) {
      if (e instanceof DeadlineError) throw new TmsError('deadline', 'deadline passed before the call could be sent');
      throw e;
    }
  }

  // GET with retries on 5xx, timeouts and network errors; 429 pauses the key and tries again.
  async function read<T>(tenant: TmsTenant, path: string, schema: z.ZodType<T>, opts: CallOptions): Promise<T> {
    let pauses = 0;
    for (let attempt = 1; ; attempt++) {
      await waitTurn(tenant, opts);
      if (opts.beforeSend && !(await opts.beforeSend())) throw new TmsError('lease_lost', 'lease lost before the call');
      const left = (opts.deadlineAt ?? Infinity) - now().getTime();
      const r = await send(tenant, 'GET', path, undefined, undefined, Math.min(cfg.timeoutMs, Math.max(1, left)));
      if (r.kind === 'response' && r.status === 429 && pauses < MAX_429_PAUSES) {
        pauses++;
        attempt--;
        tenant.limiter.pause(retryAfterMs(r.headers));
        continue;
      }
      if (r.kind === 'response' && r.status < 500) return parseOrThrow(tenant, r, schema);
      if (attempt >= READ_TRIES) throw new TmsError('unavailable', `TMS unavailable after ${attempt} tries`, r.kind === 'response' ? r.status : undefined);
      const wait = jitter(READ_WAITS_MS[attempt - 1] ?? 3000);
      if (opts.deadlineAt !== undefined && now().getTime() + wait > opts.deadlineAt) {
        throw new TmsError('unavailable', 'TMS unavailable before the deadline');
      }
      await sleep(wait);
    }
  }

  function parseOrThrow<T>(tenant: TmsTenant, r: Extract<Sent, { kind: 'response' }>, schema: z.ZodType<T>): T {
    if (r.status === 401 || r.status === 403) {
      tenant.onKeyRejected?.(r.status);
      throw new TmsError('key_rejected', 'TMS key rejected', r.status);
    }
    if (r.status === 404) throw new TmsError('not_found', 'not found in the TMS', 404, errorCode(r.json));
    if (r.status >= 300) throw new TmsError('rejected', `TMS refused with ${r.status}`, r.status, errorCode(r.json));
    const parsed = schema.safeParse(r.json);
    if (!parsed.success) throw new TmsError('bad_shape', `unexpected TMS response in: ${badFields(parsed.error)}`, r.status);
    return parsed.data;
  }

  // One attempt. The caller retries, with the same key, as section 5.4 says.
  async function write(tenant: TmsTenant, kind: WriteKind, awb: string, body: unknown, idemKey: string, opts: CallOptions): Promise<WriteResult> {
    try {
      await waitTurn(tenant, opts);
    } catch {
      return { outcome: 'not_sent', reason: 'deadline' };
    }
    if (opts.beforeSend && !(await opts.beforeSend())) return { outcome: 'not_sent', reason: 'lease_lost' };
    const r = await send(tenant, 'POST', `/v1/shipments/${encodeURIComponent(awb)}/${WRITE_PATH[kind]}`, body, idemKey);
    if (r.kind === 'timeout') return { outcome: 'unclear', error: 'timeout' };
    if (r.kind === 'network') return { outcome: 'unclear', error: 'network' };
    if (r.kind === 'refused') return { outcome: 'not_sent', reason: 'refused' };

    const { status } = r;
    if (status === 429) {
      const wait = retryAfterMs(r.headers);
      tenant.limiter.pause(wait);
      return { outcome: 'not_sent', reason: 'rate_limited', retryAfterMs: wait };
    }
    if (status === 401 || status === 403) {
      tenant.onKeyRejected?.(status);
      return { outcome: 'key_rejected', status };
    }
    if (status === 409) return { outcome: 'conflict', status, code: errorCode(r.json) };
    if (status === 400 || status === 404 || status === 422) return { outcome: 'rejected', status, code: errorCode(r.json) };
    if (status >= 500) return { outcome: 'unclear', status, error: 'server' };
    if (status >= 200 && status < 300) {
      const parsed = S.Shipment.safeParse(r.json);
      if (!parsed.success) return { outcome: 'unclear', status, error: 'bad_shape' };
      return { outcome: 'ok', shipment: parsed.data, replay: r.headers.get('idempotent-replay') === 'true' };
    }
    return { outcome: 'unclear', status, error: 'unexpected' };
  }

  return {
    write,

    async findNdr(tenant: TmsTenant, awb: string, opts: CallOptions): Promise<S.Ndr | null> {
      const page = await read(tenant, `/v1/ndr?awb=${encodeURIComponent(awb)}`, S.NdrPage, opts);
      return page.data[0] ?? null;
    },

    // One page of open NDRs, oldest first. The sandbox caps per_page at 50.
    openNdrPage(tenant: TmsTenant, page: number, opts: CallOptions): Promise<S.NdrPage> {
      return read(tenant, `/v1/ndr?status=open&page=${page}&per_page=${PAGE_SIZE}`, S.NdrPage, opts);
    },

    // Reads open NDRs page by page from `fromPage`, calling onPage after each, until next_page is null.
    async listOpenNdrs(
      tenant: TmsTenant,
      fromPage: number,
      onPage: (page: number, rows: S.Ndr[], nextPage: number | null, total: number) => Promise<void>,
      opts: CallOptions,
    ): Promise<void> {
      let page: number | null = fromPage;
      while (page !== null) {
        const res: S.NdrPage = await read(tenant, `/v1/ndr?status=open&page=${page}&per_page=${PAGE_SIZE}`, S.NdrPage, opts);
        await onPage(page, res.data, res.next_page, res.total);
        page = res.next_page;
      }
    },

    getShipment(tenant: TmsTenant, awb: string, opts: CallOptions): Promise<S.Shipment> {
      return read(tenant, `/v1/shipments/${encodeURIComponent(awb)}`, S.Shipment, opts);
    },

    checkPincode(tenant: TmsTenant, pincode: string, opts: CallOptions): Promise<S.Pincode> {
      return read(tenant, `/v1/pincodes/${encodeURIComponent(pincode)}`, S.Pincode, opts);
    },

    async registerWebhook(tenant: TmsTenant, url: string, idemKey: string): Promise<void> {
      await waitTurn(tenant, { priority: 5 });
      const r = await send(tenant, 'POST', '/v1/webhooks', { url }, idemKey);
      if (r.kind !== 'response' || r.status >= 300) {
        throw new TmsError('unavailable', 'webhook registration failed', r.kind === 'response' ? r.status : undefined);
      }
    },

    // One try. The sandbox ignores the Idempotency-Key here (docs/tms-findings.md, check 11), so a retry
    // can make a second NDR; src/sync/demo.ts decides about that.
    async createSandboxNdr(
      tenant: TmsTenant,
      body: { reason_code: string; language: string | null; customer_name: string },
      opts: CallOptions,
    ): Promise<S.Ndr> {
      await waitTurn(tenant, opts);
      const r = await send(tenant, 'POST', '/v1/sandbox/ndr', body);
      if (r.kind !== 'response') throw new TmsError('unavailable', 'sandbox NDR not created', undefined, r.kind === 'timeout' ? 'timeout' : 'network');
      if (r.status >= 500) throw new TmsError('unavailable', 'sandbox NDR not created', r.status, errorCode(r.json));
      if (r.status === 429) tenant.limiter.pause(retryAfterMs(r.headers));
      return parseOrThrow(tenant, r, S.Ndr);
    },
  };
}

export type TmsClient = ReturnType<typeof createTmsClient>;
