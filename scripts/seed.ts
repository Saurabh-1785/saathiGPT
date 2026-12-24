// npm run seed: the rows the app needs before it goes live (section 16.4, step 8).
// The pilot brands, app_settings and the two console users.
//
//   npm run seed    uses DATABASE_URL, PILOT_BRANDS, ADMIN_* and DEMO_* from .env
//
// It can run again: brands are matched by their TMS name and keep their other settings,
// and only the brands in PILOT_BRANDS contact customers by themselves. A user keeps the same id and
// gets the password in .env. No email or password is ever printed.
import { pathToFileURL } from 'node:url';
import { hashPassword, MIN_PASSWORD } from '../src/crypto.ts';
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

export type ConsoleUser = { email: string; password: string; name: string; role: 'admin' | 'agent'; phoneAccess: boolean };

// The first admin, and the judges' account: an agent that cannot see phone numbers (section 10.2).
// A pair that is not set is left out. An error names the variable, never its value.
export function consoleUsers(env: Record<string, string | undefined>): ConsoleUser[] {
  const kinds = [
    { prefix: 'ADMIN', name: 'Admin', role: 'admin', phoneAccess: true },
    { prefix: 'DEMO', name: 'Demo agent', role: 'agent', phoneAccess: false },
  ] as const;
  const users: ConsoleUser[] = [];
  for (const { prefix, ...rest } of kinds) {
    const email = (env[`${prefix}_EMAIL`] ?? '').trim().toLowerCase();
    const password = env[`${prefix}_PASSWORD`] ?? '';
    if (!email && !password) continue;
    if (!email || !password) throw new Error(`set both ${prefix}_EMAIL and ${prefix}_PASSWORD`);
    if (password.length < MIN_PASSWORD) throw new Error(`${prefix}_PASSWORD must be at least ${MIN_PASSWORD} characters`);
    users.push({ ...rest, email, password });
  }
  if (new Set(users.map((u) => u.email)).size < users.length) throw new Error('ADMIN_EMAIL and DEMO_EMAIL must be different');
  return users;
}

export async function seedUsers(db: Db, users: ConsoleUser[]): Promise<void> {
  for (const { password, ...user } of users) await q.saveOpsUser(db, { ...user, passwordHash: await hashPassword(password) });
}

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set');
  const pilotBrands = (process.env.PILOT_BRANDS ?? 'boAt,Mamaearth,Wakefit').split(',').map((s) => s.trim()).filter(Boolean);
  const users = consoleUsers(process.env);
  const db = connect(url);
  try {
    await migrate(db);
    await seedBrandsAndSettings(db, { pilotBrands });
    await seedUsers(db, users);
    process.stdout.write(`seeded: ${pilotBrands.length} pilot brands, tms_change_policy, console users: ${users.map((u) => u.name).join(', ') || 'none (ADMIN_* and DEMO_* are not set)'}\n`);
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
