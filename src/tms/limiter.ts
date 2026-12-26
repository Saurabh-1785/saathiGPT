// Sliding window per TMS key (section 2.3, rule 7): keep the send times of the last `max` calls;
// a new call waits until the oldest is `windowMs` old. Waiting calls go out by priority.
// 1 customer writes and opt-outs, 2 customer reads, 3 ops actions, 4 background retries, 5 polling.
import { now } from '../clock.ts';

export type Priority = 1 | 2 | 3 | 4 | 5;
const POLL: Priority = 5;

export class DeadlineError extends Error {
  constructor() {
    super('deadline passed while waiting for the TMS limit');
  }
}

type Waiter = { priority: Priority; order: number; resolve: () => void; reject: (e: Error) => void; timer?: ReturnType<typeof setTimeout> };

export class Limiter {
  private sent: { at: number; priority: Priority }[] = [];
  private waiting: Waiter[] = [];
  private pausedUntil = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private order = 0;

  private readonly opts: { max: number; windowMs: number; pollShare: number };

  constructor(opts: { max: number; windowMs: number; pollShare: number }) {
    this.opts = opts;
  }

  // Resolves when this call may be sent. Rejects with DeadlineError if `deadlineAt` comes first or is over.
  acquire(priority: Priority, deadlineAt?: number): Promise<void> {
    return new Promise((resolve, reject) => {
      if (deadlineAt !== undefined && deadlineAt <= now().getTime()) return reject(new DeadlineError());
      const w: Waiter = { priority, order: this.order++, resolve, reject };
      if (deadlineAt !== undefined) {
        w.timer = setTimeout(() => {
          this.waiting = this.waiting.filter((x) => x !== w);
          reject(new DeadlineError());
        }, Math.max(0, deadlineAt - now().getTime()));
      }
      this.waiting.push(w);
      this.waiting.sort((a, b) => a.priority - b.priority || a.order - b.order);
      this.pump();
    });
  }

  // After a 429: no call on this key until the pause is over.
  pause(ms: number): void {
    this.pausedUntil = Math.max(this.pausedUntil, now().getTime() + ms);
    this.pump();
  }

  sentInWindow(): number {
    this.forget(now().getTime());
    return this.sent.length;
  }

  // While a 429 pause runs, when it ends.
  pauseEnds(): number | null {
    return this.pausedUntil > now().getTime() ? this.pausedUntil : null;
  }

  private forget(t: number): void {
    while (this.sent.length && this.sent[0]!.at <= t - this.opts.windowMs) this.sent.shift();
  }

  private pump(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    const t = now().getTime();
    this.forget(t);

    while (this.waiting.length) {
      if (t < this.pausedUntil) return this.wakeAt(this.pausedUntil);
      if (this.sent.length >= this.opts.max) return this.wakeAt(this.sent[0]!.at + this.opts.windowMs);

      const next = this.waiting[0]!;
      if (next.priority === POLL) {
        // Polling is last in the queue, so nothing more urgent is waiting. It may use only its share.
        const polls = this.sent.filter((s) => s.priority === POLL);
        if (polls.length >= this.opts.pollShare) return this.wakeAt(polls[0]!.at + this.opts.windowMs);
      }
      this.waiting.shift();
      if (next.timer) clearTimeout(next.timer);
      this.sent.push({ at: t, priority: next.priority });
      next.resolve();
    }
  }

  private wakeAt(at: number): void {
    this.timer = setTimeout(() => this.pump(), Math.max(0, at - now().getTime()));
  }
}
