// scripts/seed.ts, the part for brands and settings (sections 4.4 and 14.3). PGlite.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../src/db/client.ts';
import * as q from '../src/db/queries.ts';
import { seedBrandsAndSettings } from '../scripts/seed.ts';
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
