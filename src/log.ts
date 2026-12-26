// The only logger. It writes a fixed list of fields and nothing else (section 11.2).
// Request and response bodies, phones, names and addresses never reach it.
import pino from 'pino';
import { asciiDigits } from './read/digits.ts';

export type LogFields = {
  req_id?: string;
  route?: string;
  conversation_id?: string;
  awb?: string;
  status?: number | string;
  duration_ms?: number;
  code?: string;
  error?: unknown;
  startup_ms?: number;
  first_db_ms?: number;
  port?: number;
  count?: number;
  // Whether a forged X-Forwarded-For entry was taken for the visitor (src/routes/client-ip.ts).
  forged_used?: boolean;
  // Field names only, never values: the shape of an unknown webhook payload (sandbox check 12).
  fields?: string[];
};

const ALLOWED = new Set<string>([
  'req_id', 'route', 'conversation_id', 'awb', 'status', 'duration_ms',
  'code', 'error', 'startup_ms', 'first_db_ms', 'port', 'count', 'fields', 'forged_used',
]);

const EMAIL = /[\w.+-]+@[\w-]+(\.[\w-]+)+/g;
const PHONE = /(\+?91[\s-]?)?\b\d{5}[\s-]?\d{5}\b/g;
const LONG_NUMBER = /\d{5,}/g;

export function maskText(text: string): string {
  return asciiDigits(text).replace(EMAIL, '[EMAIL]').replace(PHONE, '[PHONE]').replace(LONG_NUMBER, '[NUM]');
}

function errorText(error: unknown): string {
  if (error instanceof Error) return maskText(`${error.name}: ${error.message}\n${error.stack ?? ''}`);
  return maskText(String(error));
}

function clean(fields: LogFields): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(fields)) {
    if (!ALLOWED.has(k) || v === undefined) continue;
    if (k === 'error') out.error = errorText(v);
    else if (k === 'fields') out.fields = (v as string[]).slice(0, 50).map((f) => maskText(String(f)).slice(0, 60));
    else if (typeof v === 'string' && k !== 'awb') out[k] = maskText(v);
    else out[k] = v;
  }
  return out;
}

type Destination = { write: (line: string) => void };

export function createLogger(destination?: Destination) {
  const base = pino(
    {
      level: process.env.LOG_LEVEL ?? 'info',
      base: undefined,
      messageKey: 'event',
      timestamp: pino.stdTimeFunctions.isoTime,
      formatters: { level: (label) => ({ level: label }) },
    },
    destination ?? pino.destination(1),
  );
  return {
    debug: (event: string, fields: LogFields = {}) => base.debug(clean(fields), event),
    info: (event: string, fields: LogFields = {}) => base.info(clean(fields), event),
    warn: (event: string, fields: LogFields = {}) => base.warn(clean(fields), event),
    error: (event: string, fields: LogFields = {}) => base.error(clean(fields), event),
  };
}

export const log = createLogger();
