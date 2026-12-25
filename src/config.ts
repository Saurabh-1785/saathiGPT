// Reads and checks every environment variable (section 14). Stops with a clear
// message naming the bad variables. Error messages never contain the values.
import { z } from 'zod';
import { normalPhone } from './crypto.ts';

const bool = z.enum(['true', 'false']).transform((v) => v === 'true');
const int = z.coerce.number().int().nonnegative();

const key32 = z.string().refine(
  (v) => /^[A-Za-z0-9+/]+={0,2}$/.test(v) && Buffer.from(v, 'base64').length === 32,
  'must be 32 bytes in base64',
);

const databaseUrl = z
  .string()
  .refine((v) => /^postgres(ql)?:\/\//.test(v), 'must start with postgresql://')
  .refine((v) => !v.includes('-pooler'), 'use the Neon direct connection, not the -pooler host');

// Comma-separated phones, each kept as its last 10 digits. The message never shows a value.
const phoneList = z.string().transform((v, ctx) => {
  const phones = v.split(',').map((p) => p.trim()).filter(Boolean).map(normalPhone);
  if (phones.some((p) => p === null)) {
    ctx.addIssue({ code: 'custom', message: 'each entry must be a 10-digit phone number' });
    return z.NEVER;
  }
  return phones as string[];
});

const llmModel = z
  .string()
  .refine((v) => v === 'off' || v === 'fake' || v.startsWith('sarvam-'), 'must be off, fake or a sarvam- model');

const prices = z
  .string()
  .transform((v, ctx) => {
    try {
      return JSON.parse(v) as unknown;
    } catch {
      ctx.addIssue({ code: 'custom', message: 'must be JSON' });
      return z.NEVER;
    }
  })
  .pipe(z.object({ in: z.number().nonnegative(), cached: z.number().nonnegative(), out: z.number().nonnegative() }));

const schema = z
  .object({
    NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
    PORT: int.default(8080),
    PUBLIC_URL: z.url(),
    DATABASE_URL: databaseUrl,
    TMS_BASE_URL: z.url(),
    TMS_API_KEY: z.string().min(1),
    TMS_WEBHOOK_SECRET: z.string().min(32, 'must be at least 32 characters'),
    ENCRYPTION_KEY: key32,
    PHONE_HASH_KEY: key32,
    SESSION_SECRET: key32,
    // Missing means off: both hooks then answer 404 (section 9.2).
    EVAL_HOOKS_ENABLED: bool.default(false),
    // Proxies between the visitor and the app: 1 on Northflank (src/routes/client-ip.ts).
    TRUSTED_PROXY_HOPS: z.coerce.number().int().min(1).max(5).default(1),
    // The one phone every sandbox NDR shares (section 3.6). Never a real customer's number.
    SHARED_TEST_PHONES: phoneList.default([]),

    LLM_MODEL: llmModel,
    SARVAM_API_KEY: z.string().default(''),
    LLM_TIMEOUT_MS: int.default(6000),
    LLM_DAILY_CAP_INR: z.coerce.number().nonnegative().default(10),
    LLM_PRICES_JSON: prices.default({ in: 10, cached: 0.25, out: 25 }),

    EVAL_DEADLINE_MS: int.default(55000),
    CHAT_DEADLINE_MS: int.default(25000),
    TMS_TIMEOUT_MS: int.default(5000),
    TMS_WINDOW_MAX: int.default(28),
    TMS_WINDOW_MS: int.default(61000),
    TMS_POLL_SHARE: int.default(14),
    SYNC_ENABLED: bool.default(true),
    POLL_INTERVAL_MIN: int.default(10),
    POLL_START_DELAY_S: int.default(90),
    PILOT_BRANDS: z
      .string()
      .default('boAt,Mamaearth,Wakefit')
      .transform((v) => v.split(',').map((s) => s.trim()).filter(Boolean)),
    MAX_AUTO_OPEN: int.default(60),
    GO_LIVE_AT: z.iso.datetime({ offset: true }).default('2026-12-27T12:00:00+05:30'),
    SLOT_CLOSE_MORNING: int.max(23).default(9),
    SLOT_CLOSE_AFTERNOON: int.max(23).default(12),
    SLOT_CLOSE_EVENING: int.max(23).default(16),
    WA_MESSAGE_PRICE_INR: z.coerce.number().nonnegative().default(0.1357),
    // The judges' sign-in, shown on the home page. ADMIN_EMAIL is read only to never show that account.
    DEMO_EMAIL: z.string().default(''),
    DEMO_PASSWORD: z.string().default(''),
    ADMIN_EMAIL: z.string().default(''),
    DEMO_PAGE_ENABLED: bool.default(true),
    DEMO_TOOLS_ENABLED: bool.default(true),
    LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
    FAKE_NOW: z.iso.datetime({ offset: true }).optional(),
  })
  .superRefine((c, ctx) => {
    if (c.LLM_MODEL.startsWith('sarvam-') && !c.SARVAM_API_KEY) {
      ctx.addIssue({ code: 'custom', path: ['SARVAM_API_KEY'], message: 'is needed when LLM_MODEL is a Sarvam model' });
    }
    if (c.EVAL_HOOKS_ENABLED && c.SHARED_TEST_PHONES.length === 0) {
      ctx.addIssue({ code: 'custom', path: ['SHARED_TEST_PHONES'], message: 'is needed when EVAL_HOOKS_ENABLED is true' });
    }
    if (c.NODE_ENV === 'production' && c.FAKE_NOW) {
      ctx.addIssue({ code: 'custom', path: ['FAKE_NOW'], message: 'must not be set in production' });
    }
  });

export type Config = z.infer<typeof schema>;

// Used only by `npm run warm` during the image build, which has no secrets.
const fakeKey = Buffer.alloc(32).toString('base64');
const WARM_VALUES: Record<string, string> = {
  PUBLIC_URL: 'http://localhost:8080',
  DATABASE_URL: 'postgresql://warm:warm@localhost:5432/warm',
  TMS_BASE_URL: 'http://localhost:9',
  TMS_API_KEY: 'warm',
  TMS_WEBHOOK_SECRET: 'w'.repeat(32),
  ENCRYPTION_KEY: fakeKey,
  PHONE_HASH_KEY: fakeKey,
  SESSION_SECRET: fakeKey,
  EVAL_HOOKS_ENABLED: 'false',
  LLM_MODEL: 'off',
  SYNC_ENABLED: 'false',
};

export class ConfigError extends Error {}

export function loadConfig(env: Record<string, string | undefined>, opts: { warm?: boolean } = {}): Config {
  const input = opts.warm ? { ...env, ...WARM_VALUES } : env;
  const cleaned = Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined && v !== ''));
  const result = schema.safeParse(cleaned);
  if (result.success) return result.data;
  const lines = result.error.issues.map((i) => `  ${i.path.join('.') || '(root)'}: ${i.message}`);
  throw new ConfigError(`Bad environment variables:\n${lines.join('\n')}`);
}
