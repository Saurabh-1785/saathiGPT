// Start order (section 16.9): open the database (do not wait), read settings, register the routes,
// listen, and only then run migrations once the database answers. /health never waits for it.
// After that, in the background: old unclear writes are read back, then overdue timers run, and
// the sync waits POLL_START_DELAY_S before its first import or poll.
import cookie from '@fastify/cookie';
import Fastify from 'fastify';
import { randomUUID } from 'node:crypto';
import { flushCompileCache } from 'node:module';
import { hostname } from 'node:os';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createEngine } from './chat/engine.ts';
import { fixClock, istDate, now } from './clock.ts';
import { type Config, ConfigError, loadConfig } from './config.ts';
import { createCipher, createPhoneHasher } from './crypto.ts';
import { connect, type Db, watchChanges } from './db/client.ts';
import { migrate } from './db/migrate.ts';
import * as q from './db/queries.ts';
import { noteChange } from './live.ts';
import { llmFromConfig } from './llm/client.ts';
import { log } from './log.ts';
import { authRoutes } from './routes/auth.ts';
import { chatRoutes } from './routes/chat.ts';
import { trustHops } from './routes/client-ip.ts';
import { demoRoutes } from './routes/demo.ts';
import { errorHandling } from './routes/errors.ts';
import { evalRoutes } from './routes/eval.ts';
import { pageHeaders } from './routes/headers.ts';
import { healthRoutes } from './routes/health.ts';
import { homeRoutes } from './routes/home.ts';
import { opsRoutes } from './routes/ops.ts';
import { consoleHealth } from './routes/ops-read.ts';
import { staticRoutes } from './routes/static.ts';
import { webhookRoutes } from './routes/webhook.ts';
import { createScheduler } from './scheduler.ts';
import { createSessions } from './session.ts';
import { createDemoStarter } from './sync/demo.ts';
import { ingestNdr } from './sync/ingest.ts';
import { createSync } from './sync/poll.ts';
import { createTmsClient } from './tms/client.ts';
import { createTenants } from './tms/tenants.ts';
import { createWriteService } from './write/service.ts';

const STOP_GRACE_MS = 10_000;
const BODY_LIMIT = 4096;

// Everything the routes use, built once. Tests pass PGlite and the fake TMS.
export function createServices(o: { config: Config; db: Db; tmsFetch?: typeof fetch; instanceId?: string }) {
  const { config } = o;
  const db = watchChanges(o.db, noteChange);
  const tms = createTmsClient({ baseUrl: config.TMS_BASE_URL, timeoutMs: config.TMS_TIMEOUT_MS, ...(o.tmsFetch ? { fetch: o.tmsFetch } : {}) });
  const cipher = createCipher(config.ENCRYPTION_KEY);
  const sessions = createSessions(config.SESSION_SECRET);
  const tenants = createTenants({
    db,
    cipher,
    limits: { max: config.TMS_WINDOW_MAX, windowMs: config.TMS_WINDOW_MS, pollShare: config.TMS_POLL_SHARE },
  });
  const instanceId = o.instanceId ?? `${hostname()}:${randomUUID().slice(0, 8)}`;
  const closes = { morning: config.SLOT_CLOSE_MORNING, afternoon: config.SLOT_CLOSE_AFTERNOON, evening: config.SLOT_CLOSE_EVENING };
  const scheduler = createScheduler({ db });
  const writes = createWriteService({
    db, tms, tenantFor: tenants.tenantFor, instanceId, timing: { callTimeoutMs: config.TMS_TIMEOUT_MS }, closes, onDue: scheduler.write,
  });
  const llm = llmFromConfig(config);
  const engine = createEngine({
    db, tms, tenantFor: tenants.tenantFor, writes, llm: llm?.read ?? null,
    closes,
    onTimerSet: scheduler.timer,
  });
  scheduler.connect({ engine, writes });
  const hashPhone = createPhoneHasher(config.PHONE_HASH_KEY, config.SHARED_TEST_PHONES);
  const ingest = (tenantId: string, ndr: Parameters<typeof ingestNdr>[3], source: Parameters<typeof ingestNdr>[4], firstImport?: boolean) =>
    ingestNdr(db, { hashPhone, encrypt: cipher.encrypt, pilotBrands: config.PILOT_BRANDS }, tenantId, ndr, source, firstImport);
  const sync = createSync({
    db, tms, ingest, engine,
    maxAutoOpen: config.MAX_AUTO_OPEN,
    intervalMs: config.POLL_INTERVAL_MIN * 60_000,
    startDelayMs: config.POLL_START_DELAY_S * 1000,
    pollsEnabled: config.SYNC_ENABLED,
  });
  const ownTenant = () => tenants.forKey(config.TMS_API_KEY);
  let ownTenantId: string | null = null;
  const demoStarter = createDemoStarter({
    db, tms, ownTenant, sync, pilotBrands: config.PILOT_BRANDS, deadlineMs: config.CHAT_DEADLINE_MS,
    ownTenantId: () => {
      if (!ownTenantId) throw new Error('our own TMS tenant is not saved yet');
      return ownTenantId;
    },
  });
  const startedAt = now();
  let lastWebhookAt: Date | null = null;

  // The Status page's numbers that are in memory (section 10.9).
  function status() {
    const s = sync.status();
    const { limiter } = ownTenant();
    const l = llm?.status();
    const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());
    return {
      started_at: startedAt,
      sync: {
        on: s.startedAt !== null, last_webhook_at: lastWebhookAt, last_success_at: iso(s.lastSuccessAt),
        ndrs_imported: s.imported, import_done: s.importDone, pages_left: s.pagesLeft,
      },
      tms: { calls: limiter.sentInWindow(), max: config.TMS_WINDOW_MAX, window_s: config.TMS_WINDOW_MS / 1000, paused_until: iso(limiter.pauseEnds()) },
      demo: { on: config.DEMO_PAGE_ENABLED, ...demoStarter.status() },
      llm: {
        model: config.LLM_MODEL, off: l?.off ?? null, failures_last_hour: l?.failuresLastHour ?? 0,
        cost_today_inr: Math.round((l?.spentTodayInr ?? 0) * 100) / 100, cap_inr: config.LLM_DAILY_CAP_INR,
      },
    };
  }

  // Once the database answers: migrations under a lock, our own tenant, today's LLM spending.
  // If it fails, the next request tries again; nothing retries on a timer (rule 9).
  let started: Promise<void> | null = null;
  async function whenDatabaseAnswers(): Promise<void> {
    const t = performance.now();
    const applied = await migrate(db);
    log.info('database_ready', { first_db_ms: Math.round(performance.now() - t), count: applied.length });
    ownTenantId = await tenants.idFor(config.TMS_API_KEY, 'own').catch((error: unknown) => {
      log.error('own_tenant_failed', { error });
      return null;
    });
    if (llm) llm.addSpent(await q.llmCostSince(db, new Date(`${istDate()}T00:00:00+05:30`)));
  }
  const ready = () => {
    if (!started) {
      started = whenDatabaseAnswers().catch((e: unknown) => {
        started = null;
        throw e;
      });
      started.then(() => background()).catch(() => {});
    }
    return started;
  };

  // The sync needs our own tenant: its saved NDR ids and where the first import stopped.
  let syncLoad: Promise<void> | null = null;
  function syncReady(): Promise<void> {
    syncLoad ??= ready()
      .then(() => {
        if (!ownTenantId) throw new Error('our own TMS tenant is not saved yet');
        return sync.load({ tenantId: ownTenantId, tenant: ownTenant() });
      })
      .catch((e: unknown) => {
        syncLoad = null;
        throw e;
      });
    return syncLoad;
  }

  // Section 16.9, step 6: once the database is ready, whoever asked first, and never before a
  // customer request. It runs once per start.
  let backgroundRun: Promise<void> | null = null;
  function background(): Promise<void> {
    backgroundRun ??= ready()
      .then(() => {
        if (config.SYNC_ENABLED) sync.later(() => syncReady().then(() => sync.start()));
        return scheduler.start();
      })
      .catch((e: unknown) => {
        backgroundRun = null;
        log.error('background_start_failed', { error: e });
      });
    return backgroundRun;
  }

  return {
    ready,
    background,
    stop: () => {
      scheduler.stop();
      sync.stop();
    },
    engine,
    llm,
    sync,
    auth: { db, sessions, ready },
    ops: {
      db, engine, sync, tms, tenantFor: tenants.tenantFor, cipher, sessions, ready, syncReady,
      health: () => consoleHealth({ sync: sync.status(), keyRejectedAt: ownTenant().rejectedAt ?? null, llmOff: llm?.status().off ?? null }),
      status, maxAutoOpen: config.MAX_AUTO_OPEN, closes, goLiveAt: new Date(config.GO_LIVE_AT), messagePriceInr: config.WA_MESSAGE_PRICE_INR,
      demoTools: config.DEMO_TOOLS_ENABLED, deadlineMs: config.CHAT_DEADLINE_MS,
    },
    chat: { db, engine, deadlineMs: config.CHAT_DEADLINE_MS, ready },
    demo: { enabled: config.DEMO_PAGE_ENABLED, db, starter: demoStarter, ready: syncReady },
    webhook: {
      secret: config.TMS_WEBHOOK_SECRET,
      onHint: (body: unknown) => {
        lastWebhookAt = now();
        sync.later(() => syncReady().then(() => sync.hint(body)));
      },
    },
    home: { demoPage: config.DEMO_PAGE_ENABLED, demoEmail: config.DEMO_EMAIL, demoPassword: config.DEMO_PASSWORD, adminEmail: config.ADMIN_EMAIL },
    trustedProxies: config.TRUSTED_PROXY_HOPS,
    webRoot: resolve('dist/web'),
    hooks: {
      enabled: config.EVAL_HOOKS_ENABLED,
      deadlineMs: config.EVAL_DEADLINE_MS,
      db, tms, tenants, engine, ready,
      ingest: (tenantId: string, ndr: Parameters<typeof ingestNdr>[3]) => ingest(tenantId, ndr, 'eval'),
    },
  };
}

export type Services = ReturnType<typeof createServices>;

// Without services only /health is served.
export function buildServer(services?: Services) {
  const app = Fastify({ logger: false, bodyLimit: BODY_LIMIT, trustProxy: trustHops(services?.trustedProxies ?? 1) });

  app.addHook('onResponse', async (req, reply) => {
    const route = req.routeOptions.url ?? 'unknown';
    if (route === '/health') return;
    log.info('request', { req_id: req.id, route, status: reply.statusCode, duration_ms: Math.round(reply.elapsedTime) });
  });

  pageHeaders(app);
  errorHandling(app);
  healthRoutes(app);
  if (!services) return app;
  app.register(cookie);
  app.register(async (scope) => evalRoutes(scope, services.hooks));
  app.register(async (scope) => chatRoutes(scope, services.chat));
  app.register(async (scope) => demoRoutes(scope, services.demo));
  app.register(async (scope) => authRoutes(scope, services.auth));
  app.register(async (scope) => opsRoutes(scope, services.ops));
  webhookRoutes(app, services.webhook);
  homeRoutes(app, services.home);
  staticRoutes(app, { root: services.webRoot, demoEnabled: services.demo.enabled });
  return app;
}

async function main(): Promise<void> {
  const warm = process.argv.includes('--warm');
  let config;
  try {
    config = loadConfig(process.env, { warm });
  } catch (e) {
    if (e instanceof ConfigError) {
      process.stderr.write(`${e.message}\n`);
      process.exit(1);
    }
    throw e;
  }
  if (config.FAKE_NOW) fixClock(config.FAKE_NOW);

  // postgres.js connects on the first query, which ready() sends right after listen.
  const db = connect(config.DATABASE_URL);
  const services = createServices({ config, db });
  const app = buildServer(services);

  if (warm) {
    // Load every route once so the compile cache covers them, then stop without touching the database.
    await app.ready();
    await app.inject({ method: 'GET', url: '/health' });
    await app.close();
    flushCompileCache();
    return;
  }

  await app.listen({ host: '0.0.0.0', port: config.PORT });
  log.info('started', { port: config.PORT, startup_ms: Math.round(performance.now()) });
  services.ready().catch((error: unknown) => log.error('database_not_ready', { error }));

  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    log.info('stopping');
    setTimeout(() => process.exit(0), STOP_GRACE_MS).unref();
    // Unfinished writes and timers stay in the database for the next start.
    services.stop();
    await app.close();
    await db.end();
    process.exit(0);
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    log.error('start_failed', { error });
    process.exit(1);
  });
}
