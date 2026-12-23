// Who may write for a shipment right now (section 4.6). An in-memory queue keeps one write per
// shipment inside this app copy; the `shipment_locks` lease does the same across app copies.
import { randomUUID } from 'node:crypto';
import { now } from '../clock.ts';
import type { Db } from '../db/client.ts';
import * as q from '../db/queries.ts';

export type Lease = { shipmentId: string; holder: string; fence: number };

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function createLocks(db: Db, instanceId: string, retryMs: number) {
  const queues = new Map<string, Promise<unknown>>();

  // Runs fn alone for this shipment in this app copy.
  async function inMemory<T>(shipmentId: string, fn: () => Promise<T>): Promise<T> {
    const before = queues.get(shipmentId) ?? Promise.resolve();
    const mine = before.then(fn, fn);
    const tail = mine.catch(() => {});
    queues.set(shipmentId, tail);
    try {
      return await mine;
    } finally {
      if (queues.get(shipmentId) === tail) queues.delete(shipmentId);
    }
  }

  // Tries every retryMs until the deadline. Null: another copy holds it.
  async function take(shipmentId: string, deadlineAt: number): Promise<Lease | null> {
    const holder = `${instanceId}:${randomUUID().slice(0, 8)}`;
    for (;;) {
      const fence = await q.takeLease(db, shipmentId, holder);
      if (fence !== null) return { shipmentId, holder, fence };
      if (now().getTime() + retryMs > deadlineAt) return null;
      await sleep(retryMs);
    }
  }

  return {
    // fn gets the lease, or null if it could not be taken before the deadline.
    withLease<T>(shipmentId: string, deadlineAt: number, fn: (lease: Lease | null) => Promise<T>): Promise<T> {
      return inMemory(shipmentId, async () => {
        const lease = await take(shipmentId, deadlineAt);
        try {
          return await fn(lease);
        } finally {
          if (lease) await q.releaseLease(db, lease.shipmentId, lease.holder, lease.fence);
        }
      });
    },

    // Before every TMS call. False: the lease moved, so do not send.
    renew(lease: Lease): Promise<boolean> {
      return q.renewLease(db, lease.shipmentId, lease.holder, lease.fence);
    },
  };
}
