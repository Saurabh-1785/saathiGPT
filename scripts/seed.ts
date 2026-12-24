// npm run seed: the rows the app needs before it goes live (section 16.4, step 8).
// This part: the pilot brands and app_settings. Console users come with task 13.
//
//   npm run seed    uses DATABASE_URL and PILOT_BRANDS from .env
//
// It can run again: brands are matched by their TMS name and keep their other settings,
// and only the brands in PILOT_BRANDS contact customers by themselves.
import { pathToFileURL } from 'node:url';
import { connect, type Db } from '../src/db/client.ts';
import { migrate } from '../src/db/migrate.ts';
import * as q from '../src/db/queries.ts';
import { brandKey } from '../src/sync/ingest.ts';
import { DEFAULT_POLICY } from '../src/write/policy.ts';

export async function seedBrandsAndSettings(db: Db, o: { pilotBrands: string[] }): Promise<void> {
  await db.begin(async (tx) => {
    for (const name of o.pilotBrands) await q.upsertBrandByName(tx, { key: brandKey(name), name, autoContact: true });
    await q.setAutoContact(tx, o.pilotBrands);
    // Chosen after the sandbox checks on 23 December (section 4.4, docs/tms-findings.md).
    await q.saveSetting(tx, 'tms_change_policy', DEFAULT_POLICY);
  });
}

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set');
  const pilotBrands = (process.env.PILOT_BRANDS ?? 'boAt,Mamaearth,Wakefit').split(',').map((s) => s.trim()).filter(Boolean);
  const db = connect(url);
  try {
    await migrate(db);
    await seedBrandsAndSettings(db, { pilotBrands });
    process.stdout.write(`seeded: ${pilotBrands.length} pilot brands, tms_change_policy\n`);
  } finally {
    await db.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    process.stderr.write(`seed failed: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  });
}
