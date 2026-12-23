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
    unsafe: async (text: string) => {
      await runner.exec(text);
    },
    end: async () => {
      if (runner === root) await root.close();
    },
  });
}

// Migrating takes seconds, so each test file migrates once and every test gets a fresh clone.
let template: Promise<PGliteInterface> | undefined;

async function migratedTemplate(): Promise<PGliteInterface> {
  const pg = await PGlite.create();
  await migrate(wrap(pg, pg), 'migrations');
  return pg;
}

export async function testDb(): Promise<Db> {
  template ??= migratedTemplate();
  const pg = await (await template).clone();
  return wrap(pg, pg);
}
