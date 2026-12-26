import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { now } from '../../src/clock.ts';
import { DeadlineError, Limiter } from '../../src/tms/limiter.ts';

const opts = { max: 28, windowMs: 61_000, pollShare: 14 };

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-23T04:30:00Z') });
});
afterEach(() => {
  vi.useRealTimers();
});

// Most calls in any window of `ms` milliseconds.
function maxInWindow(times: number[], ms: number): number {
  const sorted = [...times].sort((a, b) => a - b);
  let best = 0;
  for (let i = 0, j = 0; i < sorted.length; i++) {
    while (sorted[i]! - sorted[j]! >= ms) j++;
    best = Math.max(best, i - j + 1);
  }
  return best;
}

describe('sliding window', () => {
  it('never lets more than 28 calls into any 60 seconds, even under a burst of 200', async () => {
    const limiter = new Limiter(opts);
    const sent: number[] = [];
    const calls = Array.from({ length: 200 }, (_, i) =>
      limiter.acquire(((i % 5) + 1) as 1 | 2 | 3 | 4 | 5).then(() => sent.push(now().getTime())),
    );
    await vi.advanceTimersByTimeAsync(10 * 61_000);
    await Promise.all(calls);

    expect(sent).toHaveLength(200);
    expect(maxInWindow(sent, 60_000)).toBeLessThanOrEqual(28);
    expect(maxInWindow(sent, 61_000)).toBeLessThanOrEqual(28);
  });

  it('slides: a slot frees 61 s after the oldest call, not at a fixed minute', async () => {
    const limiter = new Limiter(opts);
    for (let i = 0; i < 28; i++) {
      await limiter.acquire(1);
      await vi.advanceTimersByTimeAsync(1000);
    }
    const start = now().getTime() - 28_000;
    let at = 0;
    const next = limiter.acquire(1).then(() => (at = now().getTime()));
    await vi.advanceTimersByTimeAsync(61_000);
    await next;
    expect(at - start).toBe(61_000);
  });

  it('keeps keys apart: each limiter has its own 28', async () => {
    const a = new Limiter(opts);
    const b = new Limiter(opts);
    for (let i = 0; i < 28; i++) await a.acquire(1);
    let bDone = false;
    void b.acquire(1).then(() => (bDone = true));
    await vi.advanceTimersByTimeAsync(0);
    expect(bDone).toBe(true);
  });
});

describe('priority', () => {
  it('serves customer writes before reads, ops, retries and polling', async () => {
    const limiter = new Limiter(opts);
    for (let i = 0; i < 28; i++) await limiter.acquire(1);
    const order: number[] = [];
    for (const p of [5, 4, 3, 2, 1] as const) void limiter.acquire(p).then(() => order.push(p));
    await vi.advanceTimersByTimeAsync(61_000);
    expect(order).toEqual([1, 2, 3, 4, 5]);
  });

  it('gives polling at most 14 of the 28', async () => {
    const limiter = new Limiter(opts);
    const sent: number[] = [];
    for (let i = 0; i < 20; i++) void limiter.acquire(5).then(() => sent.push(now().getTime()));
    await vi.advanceTimersByTimeAsync(1000);
    expect(sent).toHaveLength(14);
    await vi.advanceTimersByTimeAsync(61_000);
    expect(sent).toHaveLength(20);
  });

  it('lets a customer call through while polling waits for its share', async () => {
    const limiter = new Limiter(opts);
    for (let i = 0; i < 14; i++) await limiter.acquire(5);
    let pollDone = false;
    let customerDone = false;
    void limiter.acquire(5).then(() => (pollDone = true));
    void limiter.acquire(1).then(() => (customerDone = true));
    await vi.advanceTimersByTimeAsync(0);
    expect(customerDone).toBe(true);
    expect(pollDone).toBe(false);
  });
});

describe('429 and deadlines', () => {
  it('pauses every call on the key until Retry-After has passed', async () => {
    const limiter = new Limiter(opts);
    limiter.pause(20_000);
    let at = 0;
    const start = now().getTime();
    const p = limiter.acquire(1).then(() => (at = now().getTime()));
    await vi.advanceTimersByTimeAsync(19_999);
    expect(at).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    await p;
    expect(at - start).toBe(20_000);
  });

  it('gives up at the deadline instead of waiting past it', async () => {
    const limiter = new Limiter(opts);
    for (let i = 0; i < 28; i++) await limiter.acquire(1);
    const p = limiter.acquire(2, now().getTime() + 5_000);
    const check = expect(p).rejects.toBeInstanceOf(DeadlineError);
    await vi.advanceTimersByTimeAsync(5_000);
    await check;
    // The abandoned waiter does not use a slot later.
    await vi.advanceTimersByTimeAsync(61_000);
    expect(limiter.sentInWindow()).toBe(0);
  });

  it('a call whose deadline is over is not let through, even when the window is empty', async () => {
    const limiter = new Limiter(opts);
    await expect(limiter.acquire(1, now().getTime() - 1)).rejects.toBeInstanceOf(DeadlineError);
    expect(limiter.sentInWindow()).toBe(0);
  });
});
