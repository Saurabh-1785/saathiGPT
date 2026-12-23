// One Postgres connection pool (postgres.js), behind a small Db type.
// Tests give the same type over PGlite, so every query runs on a real Postgres in tests too.
import postgres from 'postgres';

export type Value = string | number | boolean | null | Date;
export type Row = Record<string, any>;

export type Db = {
  <T extends Row = Row>(strings: TemplateStringsArray, ...values: Value[]): Promise<T[]>;
  // Runs fn in one transaction. Inside a transaction it joins the one already open.
  begin<T>(fn: (tx: Db) => Promise<T>): Promise<T>;
  // Raw SQL with no parameters, for migration files only.
  unsafe(text: string): Promise<void>;
  end(): Promise<void>;
};

type Postgres = postgres.Sql | postgres.TransactionSql;

function wrap(sql: Postgres, inTransaction: boolean): Db {
  const tag = <T extends Row = Row>(strings: TemplateStringsArray, ...values: Value[]): Promise<T[]> =>
    (sql as any)(strings, ...values) as Promise<T[]>;
  return Object.assign(tag, {
    begin: <T>(fn: (tx: Db) => Promise<T>): Promise<T> =>
      inTransaction ? fn(wrap(sql, true)) : ((sql as postgres.Sql).begin((tx) => fn(wrap(tx, true))) as Promise<T>),
    unsafe: async (text: string) => {
      await sql.unsafe(text);
    },
    end: async () => {
      if (!inTransaction) await (sql as postgres.Sql).end({ timeout: 5 });
    },
  });
}

export function connect(url: string): Db {
  const sql = postgres(url, {
    max: 5,
    // Close idle connections soon, so Neon can go to sleep (rule 9).
    idle_timeout: 30,
    // Neon may need a few seconds to wake up.
    connect_timeout: 30,
    onnotice: () => {},
  });
  return wrap(sql, false);
}
