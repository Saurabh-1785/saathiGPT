// A test hook always answers within 55 seconds (section 9.2), whatever the TMS does. The whole app, with its
// real limits and timeouts, on the test's clock.
import { describe, expect, it } from 'vitest';
import { render } from '../../src/chat/templates.ts';
import { KEY_A, type TimedChat, useTimedApp } from '../timed-app.ts';

const app = useTimedApp();
const LIMIT_MS = 55_000;
const ADDRESS = 'Flat 302, Shanti Apartments, near SBI ATM, 411001';

async function timed<T>(work: () => Promise<T>): Promise<{ result: T; ms: number }> {
  const t = Date.now();
  return { result: await app().done(work()), ms: Date.now() - t };
}
const useUp = (calls: number) => app().done(Promise.all(Array.from({ length: calls }, () => app().services.hooks.tenants.forKey(KEY_A).limiter.acquire(1))));

async function addressChat(): Promise<TimedChat> {
  const c = await app().chat(KEY_A, { reason: 'ADDRESS_ISSUE', city: 'Pune' });
  await app().pass(62_000);
  return c;
}

const TROUBLE: [string, () => unknown][] = [
  ['a 429 with Retry-After 60', () => app().fake.rateLimit(60)],
  ['a 429 with Retry-After 60 to every call', () => app().fake.rateLimit(60, 999)],
  ['28 calls already used', () => useUp(28)],
  ['a TMS that never answers', () => app().fake.hang(10 * 60_000, 999)],
  // The call goes out just before the end and hangs.
  ['a 429 with Retry-After 52, then no answer', () => {
    app().fake.rateLimit(52);
    app().fake.hang(10 * 60_000, 999);
  }],
  ['500 to every call', () => app().fake.failBefore(999)],
];

describe('every answer within 55 seconds', () => {
  it.each(TROUBLE)('the pincode check: %s', async (_name, trouble) => {
    const c = await addressChat();
    await trouble();
    const { result, ms } = await timed(() => c.say(ADDRESS));
    expect(ms).toBeLessThanOrEqual(LIMIT_MS);
    // The pincode could not be checked, so the bot still asks; nothing is written.
    expect(result).toEqual([expect.stringMatching(/^Please check: Flat 302/)]);
    expect(c.calls().filter((r) => r.method === 'POST')).toEqual([]);
  });

  it.each(TROUBLE)('the start of a chat: %s', async (_name, trouble) => {
    const ndr = app().fake.addNdr(KEY_A, { language: 'en', city: 'Pune' });
    await trouble();
    const { result, ms } = await timed(() => app().post('', { awb: ndr.awb, tms_api_key: KEY_A }));
    expect(ms).toBeLessThanOrEqual(LIMIT_MS);
    expect(result.statusCode).toBe(502);
    expect(result.json().error.code).toBe('tms_unavailable');
  });

  it.each(TROUBLE)('a "yes": %s', async (_name, trouble) => {
    const c = await app().chat(KEY_A);
    await c.ask('tomorrow morning');
    await app().pass(62_000);
    await trouble();
    const { result, ms } = await timed(() => c.say('yes'));
    expect(ms).toBeLessThanOrEqual(LIMIT_MS);
    expect(result).toEqual([render('write.noted', 'en')]);
  });

  it.each(TROUBLE)('a STOP: %s', async (_name, trouble) => {
    const c = await app().chat(KEY_A);
    await app().pass(62_000);
    await trouble();
    const { result, ms } = await timed(() => c.say('STOP'));
    expect(ms).toBeLessThanOrEqual(LIMIT_MS);
    expect(result).toEqual([render('stop.done', 'en')]);
  });

  it('a "yes" that had to wait behind a slow message of the same chat', async () => {
    const c = await addressChat();
    app().fake.hang(10 * 60_000, 999);
    const slow = c.say(ADDRESS);
    await app().pass(1000);
    const { ms } = await timed(() => c.say('yes'));
    expect(ms).toBeLessThanOrEqual(LIMIT_MS);
    await app().done(slow);
  });
});
