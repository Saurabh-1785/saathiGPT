// The pages of section 9.8, built by Vite into dist/web. The chat page is its own small bundle and
// never loads the console. Pages under /c/ send no referrer and are not indexed, so the link,
// which is the customer's only credential, does not leak.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import fastifyStatic from '@fastify/static';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { ApiError } from './errors.ts';

const CHAT_HEADERS = { 'referrer-policy': 'no-referrer', 'x-robots-tag': 'noindex', 'cache-control': 'no-store' };

export function staticRoutes(app: FastifyInstance, o: { root: string; demoEnabled?: boolean }): void {
  const pages = new Map<string, Buffer>();

  // Read once: the files change only with a new deploy.
  function html(file: string): Buffer {
    let page = pages.get(file);
    if (!page) {
      const path = join(o.root, file);
      if (!existsSync(path)) throw new ApiError(404, 'not_found', 'Not found.');
      page = readFileSync(path);
      pages.set(file, page);
    }
    return page;
  }

  const send = (file: string, headers: Record<string, string> = {}) => async (_req: unknown, reply: FastifyReply) =>
    reply.headers({ 'cache-control': 'no-cache', ...headers }).type('text/html; charset=utf-8').send(html(file));

  app.get('/', send('index.html'));
  app.get('/ops', send('index.html'));
  app.get('/ops/*', send('index.html'));
  app.get('/c/:token', send('chat.html', CHAT_HEADERS));
  if (o.demoEnabled ?? true) app.get('/demo', send('demo.html'));

  const assets = join(o.root, 'assets');
  if (existsSync(assets)) {
    // File names carry a content hash, so they may be cached for a year.
    app.register(fastifyStatic, { root: assets, prefix: '/assets/', immutable: true, maxAge: '365d', wildcard: true });
  }
}
