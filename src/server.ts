// Start order (section 16.9): read settings, register routes, listen.
// The database, migrations and background work are added on later days.
import Fastify, { type FastifyError } from 'fastify';
import { flushCompileCache } from 'node:module';
import { pathToFileURL } from 'node:url';
import { fixClock } from './clock.ts';
import { ConfigError, loadConfig } from './config.ts';
import { log } from './log.ts';
import { healthRoutes } from './routes/health.ts';

const STOP_GRACE_MS = 10_000;

export function buildServer() {
  const app = Fastify({ logger: false });

  app.addHook('onResponse', async (req, reply) => {
    const route = req.routeOptions.url ?? 'unknown';
    if (route === '/health') return;
    log.info('request', {
      req_id: req.id,
      route,
      status: reply.statusCode,
      duration_ms: Math.round(reply.elapsedTime),
    });
  });

  app.setErrorHandler<FastifyError>(async (error, req, reply) => {
    log.error('request_failed', { req_id: req.id, route: req.routeOptions.url ?? 'unknown', error });
    const status = error.statusCode && error.statusCode < 500 ? error.statusCode : 500;
    return reply.status(status).send({ error: status === 500 ? 'internal' : 'bad_request', request_id: req.id });
  });

  // The default 404 repeats the URL, which may hold a chat token.
  app.setNotFoundHandler(async (_req, reply) => reply.status(404).send({ error: 'not_found' }));

  healthRoutes(app);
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

  const app = buildServer();

  if (warm) {
    // Load every route once so the compile cache covers them, then stop.
    await app.ready();
    await app.inject({ method: 'GET', url: '/health' });
    await app.close();
    flushCompileCache();
    return;
  }

  await app.listen({ host: '0.0.0.0', port: config.PORT });
  log.info('started', { port: config.PORT, startup_ms: Math.round(performance.now()) });

  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    log.info('stopping');
    setTimeout(() => process.exit(0), STOP_GRACE_MS).unref();
    await app.close();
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
