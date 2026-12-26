// TMS keys and their tenants (section 3.7, step 3). Each key has one limiter for the life of the
// process, so 28 calls in 61 seconds holds per key, whoever calls. A key is saved as a tenant only
// after the TMS accepted it, so a wrong key leaves nothing behind.
import { now } from '../clock.ts';
import { type Cipher, keyHash } from '../crypto.ts';
import type { Db } from '../db/client.ts';
import * as q from '../db/queries.ts';
import { log } from '../log.ts';
import type { TmsTenant } from './client.ts';
import { Limiter } from './limiter.ts';

export function createTenants(o: { db: Db; cipher: Cipher; limits: { max: number; windowMs: number; pollShare: number } }) {
  const byHash = new Map<string, TmsTenant>();
  const ids = new Map<string, TmsTenant>();

  // The key's TMS tenant in memory. No database call.
  function forKey(apiKey: string): TmsTenant {
    const hash = keyHash(apiKey);
    let t = byHash.get(hash);
    if (!t) {
      t = { apiKey, limiter: new Limiter(o.limits) };
      byHash.set(hash, t);
    }
    return t;
  }

  // A key the TMS refused and that has no tenant: drop its limiter, so random keys cannot fill memory.
  function forget(apiKey: string): void {
    const t = byHash.get(keyHash(apiKey));
    if (t && ![...ids.values()].includes(t)) byHash.delete(keyHash(apiKey));
  }

  // The tenant id of a key the TMS accepted: a known hash loads its tenant, a new one is saved.
  async function idFor(apiKey: string, kind: 'own' | 'eval'): Promise<string> {
    const hash = keyHash(apiKey);
    const id = await q.ensureTenant(o.db, {
      kind, name: kind === 'own' ? 'Dellivery' : `eval-${hash.slice(0, 8)}`, apiKeyHash: hash, apiKeyEnc: o.cipher.encrypt(apiKey),
    });
    if (!id) throw new Error('another own tenant exists with a different key');
    remember(id, forKey(apiKey));
    return id;
  }

  function remember(id: string, t: TmsTenant): void {
    t.onKeyRejected = (status) => {
      log.error('tms_key_rejected', { status });
      // Saved once: the sync runs into the same refusal every 10 minutes, and must not wake the database for it.
      if (t.rejectedAt === undefined) void q.setTenantKeyStatus(o.db, id, 'rejected').catch(() => {});
      t.rejectedAt = now().getTime();
    };
    ids.set(id, t);
  }

  // For the engine and the write service: the TMS tenant of a saved tenant id.
  async function tenantFor(id: string): Promise<TmsTenant> {
    const known = ids.get(id);
    if (known) return known;
    const enc = await q.tenantKey(o.db, id);
    if (!enc) throw new Error('no such tenant');
    const t = forKey(o.cipher.decrypt(enc));
    remember(id, t);
    return t;
  }

  return { forKey, forget, idFor, tenantFor };
}

export type Tenants = ReturnType<typeof createTenants>;
