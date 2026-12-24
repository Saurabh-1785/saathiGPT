// Section 11.7: whose address the three request limits count, and the page headers.
// No database: every request here is refused, or answered with a page, before one is needed.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config.ts';
import type { Db } from '../src/db/client.ts';
import { log } from '../src/log.ts';
import { buildServer, createServices } from '../src/server.ts';

const SECRET = 'w'.repeat(40);
const key32 = (n: number) => Buffer.alloc(32, n).toString('base64');
const ENV: Record<string, string> = {
  NODE_ENV: 'test', PUBLIC_URL: 'http://localhost:8080', DATABASE_URL: 'postgresql://test:test@localhost:5432/test',
  TMS_BASE_URL: 'https://tms.test', TMS_API_KEY: 'own', TMS_WEBHOOK_SECRET: SECRET,
  ENCRYPTION_KEY: key32(1), PHONE_HASH_KEY: key32(2), SESSION_SECRET: key32(3),
  EVAL_HOOKS_ENABLED: 'true', SHARED_TEST_PHONES: '9876500000', LLM_MODEL: 'off', SYNC_ENABLED: 'false',
};
const noDb = (() => {
  throw new Error('no database in this test');
}) as unknown as Db;

let app: ReturnType<typeof buildServer>;
function makeApp(env: Record<string, string> = {}, webRoot?: string) {
  const services = createServices({ config: loadConfig({ ...ENV, ...env }), db: noDb });
  app = buildServer(webRoot ? { ...services, webRoot } : services);
}
afterEach(async () => {
  vi.restoreAllMocks();
  await app.close();
});

// Northflank keeps what the visitor sent and adds the connecting address at the end.
const PROXY = '10.20.0.5';
const VISITOR = '198.51.100.10';
const OTHER = '198.51.100.11';
const via = (url: string, forwarded: string | null) =>
  app.inject({ method: 'POST', url, payload: {}, remoteAddress: PROXY, headers: forwarded === null ? {} : { 'x-forwarded-for': forwarded } });

const LIMITS = [
  ['login', '/api/auth/login', 10],
  ['/demo', '/api/demo/conversations', 20],
  ['test hooks', '/api/eval/conversations', 300],
] as const;

describe('the visitor behind Northflank\'s proxy', () => {
  it.each(LIMITS)('%s: a new forged address in every request does not get past the limit, and another visitor is not touched', async (_name, url, max) => {
    makeApp();
    for (let i = 0; i < max; i++) expect((await via(url, `203.0.113.${i % 250}, ${VISITOR}`)).statusCode).toBe(400);
    for (const forged of ['203.0.113.251, ', `${OTHER}, `, '10.0.0.1, 10.0.0.2, ', 'rubbish, ', '']) {
      expect([forged, (await via(url, `${forged}${VISITOR}`)).statusCode]).toEqual([forged, 429]);
    }
    // Another visitor through the same proxy has a full limit, even naming the first one.
    const other = await via(url, `${VISITOR}, ${OTHER}`);
    expect(other.statusCode).toBe(400);
    expect(other.headers['x-ratelimit-remaining']).toBe(String(max - 1));
  });

  it('the number of proxies is a setting from 1 to 5, and "trust all" is not possible', async () => {
    for (const bad of ['true', '0', '6', '-1', '1.5', 'all']) expect(() => loadConfig({ ...ENV, TRUSTED_PROXY_HOPS: bad })).toThrow(/TRUSTED_PROXY_HOPS/);
    expect(loadConfig(ENV).TRUSTED_PROXY_HOPS).toBe(1);
    makeApp({ TRUSTED_PROXY_HOPS: '2' });
    const left = async (forwarded: string) => (await via('/api/auth/login', forwarded)).headers['x-ratelimit-remaining'];
    expect(await left(`203.0.113.1, ${VISITOR}, 10.0.0.9`)).toBe('9');
    expect(await left(`203.0.113.2, ${VISITOR}, 10.0.0.8`)).toBe('8');
    expect(await left(`203.0.113.2, ${OTHER}, 10.0.0.9`)).toBe('9');
  });
});

describe('the check for the live app', () => {
  const check = (forwarded: string, secret = SECRET) =>
    app.inject({ method: 'GET', url: `/api/webhooks/tms/${secret}/recent`, remoteAddress: PROXY, headers: { 'x-forwarded-for': forwarded } });

  it('says and logs how many entries arrived and whether the forged one was used, never an address', async () => {
    const lines: string[] = [];
    vi.spyOn(log, 'info').mockImplementation((event, fields) => void lines.push(JSON.stringify({ event, ...fields })));
    makeApp();
    const res = await check(`192.0.2.1, ${VISITOR}`);
    expect(res.json().forwarded).toEqual({ entries: 2, forged_used: false, inside_address: false });
    expect(lines.filter((l) => l.includes('forwarded_check')).map((l) => JSON.parse(l))).toEqual([{ event: 'forwarded_check', count: 2, forged_used: false }]);
    for (const address of ['192.0.2.1', VISITOR, PROXY]) expect(res.body + lines.join('')).not.toContain(address);
    expect((await check('192.0.2.1', 'x'.repeat(40))).statusCode).toBe(404);
  });

  it('notices a wrong number of proxies: the forged address used, or an address inside the host\'s own network', async () => {
    makeApp({ TRUSTED_PROXY_HOPS: '2' });
    expect((await check(`192.0.2.1, ${VISITOR}`)).json().forwarded).toMatchObject({ forged_used: true });
    await app.close();
    makeApp();
    for (const inside of ['10.0.0.9', '172.20.1.1', '192.168.0.4', '100.64.3.3', '::ffff:10.0.0.9', 'fd00::1']) {
      expect((await check(`192.0.2.1, ${VISITOR}, ${inside}`)).json().forwarded).toEqual({ entries: 3, forged_used: false, inside_address: true });
    }
  });
});

describe('page headers', () => {
  function withPages() {
    const root = mkdtempSync(join(tmpdir(), 'web-'));
    for (const page of ['index', 'chat', 'demo']) writeFileSync(join(root, `${page}.html`), `<html>${page}</html>`);
    makeApp({}, root);
  }
  const directives = (csp: unknown) => Object.fromEntries(String(csp).split('; ').map((d) => [d.split(' ')[0]!, d.split(' ').slice(1).join(' ')]));

  it.each(['/', '/demo', `/c/${'A'.repeat(43)}`, '/ops', '/ops/conversations/x', '/health', '/nothing', '/api/ops/x', '/api/auth/me'])('%s: only our own scripts, nosniff, and no framing', async (url) => {
    withPages();
    const res = await app.inject({ method: 'GET', url });
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    const csp = directives(res.headers['content-security-policy']);
    expect(csp).toMatchObject({ 'default-src': "'none'", 'script-src': "'self'", 'connect-src': "'self'", 'frame-ancestors': "'none'", 'base-uri': "'none'" });
    expect(String(res.headers['content-security-policy'])).not.toMatch(/unsafe-eval|https?:|\*/);
  });

  it('the chat page keeps its own headers, and only the console may add style elements', async () => {
    withPages();
    const get = async (url: string) => (await app.inject({ method: 'GET', url })).headers;
    const chat = await get(`/c/${'A'.repeat(43)}`);
    expect(chat).toMatchObject({ 'referrer-policy': 'no-referrer', 'x-robots-tag': 'noindex' });
    for (const url of ['/demo', `/c/${'A'.repeat(43)}`]) expect(directives((await get(url))['content-security-policy'])['style-src']).toBe("'self'");
    // shadcn/ui dialogs and menus add <style> elements (section 10).
    for (const url of ['/', '/ops', '/ops/x']) expect(directives((await get(url))['content-security-policy'])['style-src']).toBe("'self' 'unsafe-inline'");
  });
});
