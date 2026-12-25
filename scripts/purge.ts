// npm run purge: deletes the judges' test-hook chats or the demo chats, with everything in them.
//
//   npm run purge -- --kind demo          shows how much there is, and deletes nothing
//   npm run purge -- --kind demo --yes    deletes it
//   npm run purge -- --kind eval --yes    after 31 January: also the judges' tenants with their encrypted keys
//
// Live chats are never deleted. A STOP stays final, also when it was said in a deleted chat. In our own
// tenant the shipments stay, because the TMS still holds them, but nobody is contacted about them again.
// It uses DATABASE_URL from .env and never calls the TMS. All or nothing: if it fails, nothing is deleted.
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { connect, type Db } from '../src/db/client.ts';
import * as q from '../src/db/queries.ts';

export function purgeKind(kind: string | undefined): q.PurgeKind {
  if (kind === 'eval' || kind === 'demo') return kind;
  throw new Error('--kind must be eval or demo');
}

export async function purge(db: Db, o: { kind: q.PurgeKind; yes: boolean; print: (line: string) => void }) {
  const n = await q.purgeCounts(db, o.kind);
  const tenants = o.kind === 'eval' ? `, ${n.tenants} judge tenants with their shipments and keys` : '';
  o.print(`${o.kind}: ${n.chats} chats, ${n.messages} messages, ${n.writes} TMS writes${tenants}`);
  if (!o.yes) {
    o.print('Nothing was deleted. Add --yes to delete them.');
    return { ...n, deleted: false };
  }
  await q.purgeChats(db, o.kind);
  o.print('Deleted.');
  return { ...n, deleted: true };
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { kind: { type: 'string' }, yes: { type: 'boolean', default: false } } });
  const kind = purgeKind(values.kind);
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set');
  const db = connect(url);
  try {
    await purge(db, { kind, yes: values.yes, print: (line) => process.stdout.write(`${line}\n`) });
  } finally {
    await db.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    process.stderr.write(`purge failed: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  });
}
