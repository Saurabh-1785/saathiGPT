// Start order (section 16.9): open the database (do not wait), read settings, register the routes,
// listen, and only then run migrations once the database answers. /health never waits for it.
// After that, in the background: old unclear writes are read back, then overdue timers run.
// The poll comes with task 12.
import Fastify from 'fastify';
import { randomUUID } from 'node:crypto';
import { flushCompileCache } from 'node:module';
import { hostname } from 'node:os';
import { pathToFileURL } from 'node:url';
import { createEngine } from './chat/engine.ts';
import { fixClock, istDate } from './clock.ts';
import { type Config, ConfigError, loadConfig } from './config.ts';
import { createCipher, createPhoneHasher } from './crypto.ts';
import { connect, type Db } from './db/client.ts';
import { migrate } from './db/migrate.ts';
import * as q from './db/queries.ts';
import { llmFromConfig } from './llm/client.ts';
import { log } from './log.ts';
import { errorHandling } from './routes/errors.ts';
import { evalRoutes } from './routes/eval.ts';
import { healthRoutes } from './routes/health.ts';
import { createScheduler } from './scheduler.ts';
import { ingestNdr } from './sync/ingest.ts';
import { createTmsClient } from './tms/client.ts';
import { createTenants } from './tms/tenants.ts';
import { createWriteService } from './write/service.ts';

const STOP_GRACE_MS = 10_000;
const BODY_LIMIT = 4096;

// Everything the routes use, built once. Tests pass PGlite and the fake TMS.
export function createServices(o: { config: Config; db: Db; tmsFetch?: typeof fetch; instanceId?: string }) {
  const { config, db } = o;
  const tms = createTmsClient({ baseUrl: config.TMS_BASE_URL, timeoutMs: config.TMS_TIMEOUT_MS, ...(o.tmsFetch ? { fetch: o.tmsFetch } : {}) });
  const tenants = createTenants({
    db,
    cipher: createCipher(config.ENCRYPTION_KEY),
    limits: { max: config.TMS_WINDOW_MAX, windowMs: config.TMS_WINDOW_MS, pollShare: config.TMS_POLL_SHARE },
  });
  const instanceId = o.instanceId ?? `${hostname()}:${randomUUID().slice(0, 8)}`;
  const scheduler = createScheduler({ db });
  const writes = createWriteService({
    db, tms, tenantFor: tenants.tenantFor, instanceId, timing: { callTimeoutMs: config.TMS_TIMEOUT_MS }, onDue: scheduler.write,
  });
  const llm = llmFromConfig(config);
  const engine = createEngine({
    db, tms, tenantFor: tenants.tenantFor, writes, llm: llm?.read ?? null,
    closes: { morning: config.SLOT_CLOSE_MORNING, afternoon: config.SLOT_CLOSE_AFTERNOON, evening: config.SLOT_CLOSE_EVENING },
    onTimerSet: scheduler.timer,
  });
  scheduler.connect({ engine, writes });
  const hashPhone = createPhoneHasher(config.PHONE_HASH_KEY, config.SHARED_TEST_PHONES);

  // Once the database answers: migrations under a lock, our own tenant, today's LLM spending.
  // If it fails, the next request tries again; nothing retries on a timer (rule 9).
  let started: Promise<void> | null = null;
  async function whenDatabaseAnswers(): Promise<void> {
    const t = performance.now();
    const applied = await migrate(db);
    log.info('database_ready', { first_db_ms: Math.round(performance.now() - t), count: applied.length });
    await tenants.idFor(config.TMS_API_KEY, 'own').catch((error: unknown) => log.error('own_tenant_failed', { error }));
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

  // Section 16.9, step 6: once the database is ready, whoever asked first, and never before a
  // customer request. It runs once per start.
  let backgroundRun: Promise<void> | null = null;
  function background(): Promise<void> {
    backgroundRun ??= ready()
      .then(() => scheduler.start())
      .catch((e: unknown) => {
        backgroundRun = null;
        log.error('background_start_failed', { error: e });
      });
    return backgroundRun;
  }

  return {
    ready,
    background,
    stop: scheduler.stop,
    engine,
    llm,
    hooks: {
      enabled: config.EVAL_HOOKS_ENABLED,
      deadlineMs: config.EVAL_DEADLINE_MS,
      db, tms, tenants, engine, ready,
      ingest: (tenantId: string, ndr: Parameters<typeof ingestNdr>[3]) =>
        ingestNdr(db, { hashPhone, pilotBrands: config.PILOT_BRANDS }, tenantId, ndr, 'eval'),
    },
  };
}

export type Services = ReturnType<typeof createServices>;

// Without services only /health is served.
export function buildServer(services?: Services) {
  const app = Fastify({ logger: false, bodyLimit: BODY_LIMIT, trustProxy: true });

  app.addHook('onResponse', async (req, reply) => {
    const route = req.routeOptions.url ?? 'unknown';
    if (route === '/health') return;
    log.info('request', { req_id: req.id, route, status: reply.statusCode, duration_ms: Math.round(reply.elapsedTime) });
  });

  errorHandling(app);
  healthRoutes(app);
  if (services) app.register(async (scope) => evalRoutes(scope, services.hooks));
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
