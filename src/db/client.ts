// One Postgres connection pool (postgres.js), behind a small Db type.
// Tests give the same type over PGlite, so every query runs on a real Postgres in tests too.
import postgres from 'postgres';

export type Value = string | number | boolean | null | Date;
export type Row = Record<string, any>;

export type Db = {
  <T extends Row = Row>(strings: TemplateStringsArray, ...values: Value[]): Promise<T[]>;
  // Runs fn in one transaction. Inside a transaction it joins the one already open.
  begin<T>(fn: (tx: Db) => Promise<T>): Promise<T>;
  // A query kept in its own file, with $1, $2, ... Only metrics.sql, which only reads.
  query<T extends Row = Row>(text: string, values: Value[]): Promise<T[]>;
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
    query: async <T extends Row = Row>(text: string, values: Value[]): Promise<T[]> => (await sql.unsafe(text, values as any[])) as unknown as T[],
    unsafe: async (text: string) => {
      await sql.unsafe(text);
    },
    end: async () => {
      if (!inTransaction) await (sql as postgres.Sql).end({ timeout: 5 });
    },
  });
}

// Calls onChange after every statement or transaction that may have changed something, once it is
// saved. The console's version number goes up from here, so no service can forget it. A statement
// that starts with `with` or `select` never writes in this app outside a transaction.
export function watchChanges(db: Db, onChange: () => void): Db {
  const tag = async <T extends Row = Row>(strings: TemplateStringsArray, ...values: Value[]): Promise<T[]> => {
    const rows = await db<T>(strings, ...values);
    if (/^\s*(?:insert|update|delete)\b/i.test(strings[0]!)) onChange();
    return rows;
  };
  return Object.assign(tag, {
    begin: async <T>(fn: (tx: Db) => Promise<T>): Promise<T> => {
      const result = await db.begin(fn);
      onChange();
      return result;
    },
    query: db.query,
    unsafe: db.unsafe,
    end: db.end,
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
