// scripts/seed.ts, the part for brands and settings (sections 4.4 and 14.3). PGlite.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../src/db/client.ts';
import * as q from '../src/db/queries.ts';
import { verifyPassword } from '../src/crypto.ts';
import { consoleUsers, seedBrandsAndSettings, seedUsers } from '../scripts/seed.ts';
import { testDb } from './pglite.ts';

let db: Db;
beforeEach(async () => {
  db = await testDb();
});
afterEach(async () => {
  await db.end();
});

const brands = () =>
  db<{ key: string; name: string; auto_contact: boolean; tone: string }>`select key, name, auto_contact, tone from brands order by key`;

describe('seed: brands and settings', () => {
  it('adds the pilot brands with auto_contact, and turns it off for every other brand', async () => {
    await q.upsertBrandByName(db, { key: 'zen-home', name: 'Zen Home', autoContact: true });
    await seedBrandsAndSettings(db, { pilotBrands: ['boAt', 'Mamaearth', 'Wakefit'] });
    expect(await brands()).toEqual([
      { key: 'boat', name: 'boAt', auto_contact: true, tone: 'friendly' },
      { key: 'mamaearth', name: 'Mamaearth', auto_contact: true, tone: 'friendly' },
      { key: 'wakefit', name: 'Wakefit', auto_contact: true, tone: 'friendly' },
      { key: 'zen-home', name: 'Zen Home', auto_contact: false, tone: 'friendly' },
    ]);
  });

  it('saves tms_change_policy from section 4.4', async () => {
    await seedBrandsAndSettings(db, { pilotBrands: ['boAt'] });
    expect(await q.getSetting(db, 'tms_change_policy')).toEqual({
      second_reattempt: 'auto', rto_after_reattempt: 'auto', reattempt_after_rto: 'recent', second_address: 'auto',
    });
  });

  it('can run again: nothing is duplicated, and other brand settings are kept', async () => {
    await seedBrandsAndSettings(db, { pilotBrands: ['boAt', 'Wakefit'] });
    await db`update brands set tone = 'formal' where key = 'boat'`;
    await seedBrandsAndSettings(db, { pilotBrands: ['boAt'] });
    expect(await brands()).toEqual([
      { key: 'boat', name: 'boAt', auto_contact: true, tone: 'formal' },
      { key: 'wakefit', name: 'Wakefit', auto_contact: false, tone: 'friendly' },
    ]);
  });
});

describe('seed: console users (sections 10.2 and 14.4)', () => {
  const ENV = { ADMIN_EMAIL: 'Boss@X.test', ADMIN_PASSWORD: 'admin password 1', DEMO_EMAIL: 'judge@demo.local', DEMO_PASSWORD: 'demo password 12' };
  const users = () =>
    db<{ email: string; role: string; phone_access: boolean; password_hash: string }>`select email, role, phone_access, password_hash from ops_users order by role`;

  it('adds the admin, and the judges\' account as an agent without phone access; passwords only as hashes', async () => {
    await seedUsers(db, consoleUsers(ENV));
    const rows = await users();
    expect(rows).toMatchObject([
      { email: 'boss@x.test', role: 'admin', phone_access: true },
      { email: 'judge@demo.local', role: 'agent', phone_access: false },
    ]);
    expect(JSON.stringify(rows)).not.toContain('password 1');
    expect(await verifyPassword(ENV.DEMO_PASSWORD, rows[1]!.password_hash)).toBe(true);
  });

  it('can run again: no second user, the same ids, and a new password replaces the old one', async () => {
    await seedUsers(db, consoleUsers(ENV));
    const ids = await db`select id from ops_users order by role`;
    await seedUsers(db, consoleUsers({ ...ENV, DEMO_PASSWORD: 'another password' }));
    expect(await db`select id from ops_users order by role`).toEqual(ids);
    expect(await verifyPassword('another password', (await users())[1]!.password_hash)).toBe(true);
  });

  it('stops on a short password, half a pair or one email for both, and never prints a value', () => {
    expect(() => consoleUsers({ ...ENV, DEMO_PASSWORD: 'fake' })).toThrow(/^DEMO_PASSWORD must be at least 12 characters$/);
    expect(() => consoleUsers({ ...ENV, ADMIN_PASSWORD: '' })).toThrow(/ADMIN_EMAIL and ADMIN_PASSWORD/);
    expect(() => consoleUsers({ ...ENV, DEMO_EMAIL: 'boss@x.test' })).toThrow(/different/);
    expect(consoleUsers({})).toEqual([]);
  });
});
