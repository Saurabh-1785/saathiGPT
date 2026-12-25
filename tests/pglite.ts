// A real Postgres inside the test process (PGlite), behind the same Db type the app uses.
import { PGlite, type PGliteInterface, type Transaction } from '@electric-sql/pglite';
import type { Db, Row, Value } from '../src/db/client.ts';
import { migrate } from '../src/db/migrate.ts';

type Runner = PGliteInterface | Transaction;

function toText(strings: TemplateStringsArray): string {
  return strings.reduce((text, part, i) => `${text}$${i}${part}`);
}

function wrap(runner: Runner, root: PGliteInterface): Db {
  const tag = async <T extends Row = Row>(strings: TemplateStringsArray, ...values: Value[]): Promise<T[]> => {
    const result = await runner.query<T>(toText(strings), values);
    return result.rows;
  };
  return Object.assign(tag, {
    begin: <T>(fn: (tx: Db) => Promise<T>): Promise<T> =>
      runner === root ? root.transaction((tx) => fn(wrap(tx, root))) : fn(wrap(runner, root)),
    query: async <T extends Row = Row>(text: string, values: Value[]): Promise<T[]> => (await runner.query<T>(text, values)).rows,
    unsafe: async (text: string) => {
      await runner.exec(text);
    },
    end: async () => {
      if (runner === root) await root.close();
    },
  });
}

// One migrated database per test file (or eval run), emptied before each use. A new PGlite per test
// used about 1.7 GB per file, more than a 4 GB laptop has when several files run at once.
let shared: Promise<PGliteInterface> | undefined;

async function migrated(): Promise<PGliteInterface> {
  const pg = await PGlite.create();
  await migrate(wrap(pg, pg), 'migrations');
  return pg;
}

async function empty(pg: PGliteInterface): Promise<void> {
  const tables = await pg.query<{ name: string }>(
    "select tablename as name from pg_tables where schemaname = 'public' and tablename <> 'schema_migrations'",
  );
  // TRUNCATE does not fire the row trigger that keeps shipment_events append-only.
  await pg.exec(`truncate ${tables.rows.map((t) => `"${t.name}"`).join(', ')} restart identity cascade`);
}

export async function testDb(): Promise<Db> {
  shared ??= migrated();
  const pg = await shared;
  await empty(pg);
  // end() leaves the shared database open for the next test.
  return Object.assign(wrap(pg, pg), { end: async () => {} });
}
