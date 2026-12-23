// Runs new files from migrations/ in name order, all in one transaction under a database lock,
// so two app copies starting together cannot both run them. Returns the names it applied.
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Db } from './client.ts';

const MIGRATION_LOCK = 4_204_001;

export async function migrate(db: Db, dir = 'migrations'): Promise<string[]> {
  const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort();
  return db.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(${MIGRATION_LOCK})`;
    // The first migration creates schema_migrations itself.
    const [found] = await tx<{ ok: boolean }>`select to_regclass('schema_migrations') is not null as ok`;
    const done = new Set<string>();
    if (found?.ok) for (const r of await tx<{ name: string }>`select name from schema_migrations`) done.add(r.name);

    const applied: string[] = [];
    for (const file of files) {
      if (done.has(file)) continue;
      await tx.unsafe(await readFile(join(dir, file), 'utf8'));
      await tx`insert into schema_migrations (name) values (${file})`;
      applied.push(file);
    }
    return applied;
  });
}
