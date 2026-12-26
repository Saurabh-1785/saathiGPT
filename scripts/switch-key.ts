// npm run switch-key: gives our own tenant another TMS key, when the old one is gone (docs/runbook.md).
//
//   npm run switch-key             shows what would change, and changes nothing
//   npm run switch-key -- --yes    changes it
//
// The app must be stopped. The new key comes from NEW_TMS_API_KEY and is never printed. DATABASE_URL and
// ENCRYPTION_KEY must be those of the live app. The tenant row stays, so every opt-out stays.
// - The TMS must accept the new key: one read, repeated only when the TMS fails.
// - A booking, address, payment or return the TMS has not confirmed goes to a person. The new key never
//   sends it, because nobody can tell if the old key did. An opt-out is still sent.
// - The NDRs are imported again. Customers we dealt with under the old key get no new first message.
// All or nothing: if it fails, nothing is changed.
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { type Config, loadConfig } from '../src/config.ts';
import { createCipher, keyHash } from '../src/crypto.ts';
import { connect, type Db } from '../src/db/client.ts';
import * as q from '../src/db/queries.ts';
import { createServices } from '../src/server.ts';
import { createTmsClient, TmsError } from '../src/tms/client.ts';
import { Limiter } from '../src/tms/limiter.ts';

const CODE = 'key_switched';

type Options = { config: Config; db: Db; newKey: string; yes: boolean; print: (line: string) => void; tmsFetch?: typeof fetch };

export async function switchKey(o: Options) {
  const own = await checkedTenant(o);
  await checkAccepted(o);

  const n = await q.switchCounts(o.db, own.id);
  o.print('The TMS accepts the new key.');
  o.print(`${n.writes} open changes go to a person, ${n.optOutWrites} open opt-outs are still sent, ${n.optOuts} opt-outs stay.`);
  o.print(`${n.forgotten} saved failed deliveries with no chat are forgotten, and the import starts again.`);
  if (!o.yes) {
    o.print('Nothing was changed. Stop the app, then add --yes to change it.');
    return { ...n, switched: false };
  }
  await o.db.begin((tx) => change(tx, o, own.id));
  o.print('Changed. Now set TMS_API_KEY of the app to the new key and start it.');
  return { ...n, switched: true };
}

// Our own tenant, if the new key may take its place.
async function checkedTenant(o: Options): Promise<q.OwnTenant> {
  if (!o.newKey) throw new Error('NEW_TMS_API_KEY is not set');
  const own = await q.ownTenant(o.db);
  if (!own) throw new Error('this database has no TMS key of our own yet: start the app with TMS_API_KEY instead');
  const hash = keyHash(o.newKey);
  if (hash === own.api_key_hash) throw new Error('this is already the key in the database');
  if (await q.tenantByKey(o.db, hash)) throw new Error('the new key already belongs to another tenant in this database');
  try {
    createCipher(o.config.ENCRYPTION_KEY).decrypt(own.api_key_enc);
  } catch {
    // The live app could not read a key saved with this one.
    throw new Error('ENCRYPTION_KEY is not the one this database was filled with');
  }
  return own;
}

async function checkAccepted(o: Options): Promise<void> {
  const tms = createTmsClient({ baseUrl: o.config.TMS_BASE_URL, timeoutMs: o.config.TMS_TIMEOUT_MS, ...(o.tmsFetch ? { fetch: o.tmsFetch } : {}) });
  const limiter = new Limiter({ max: o.config.TMS_WINDOW_MAX, windowMs: o.config.TMS_WINDOW_MS, pollShare: o.config.TMS_POLL_SHARE });
  try {
    await tms.openNdrPage({ apiKey: o.newKey, limiter }, 1, { priority: 2 });
  } catch (error) {
    if (error instanceof TmsError && error.kind === 'key_rejected') throw new Error('the TMS does not accept the new key');
    throw new Error('the TMS did not answer as expected, so the new key could not be checked. Try again later');
  }
}

async function change(tx: Db, o: Options, tenantId: string): Promise<void> {
  const writes = await q.giveOpenWritesToPerson(tx, tenantId, CODE);
  for (const w of writes) {
    await q.insertEvent(tx, {
      tenantId, shipmentId: w.shipment_id, conversationId: w.conversation_id, writeId: w.id,
      type: 'tms_write_failed', actor: 'worker', data: { write_id: w.id, kind: w.kind, reason: CODE },
    });
  }
  // Only the engine changes a chat: it passes these to a person, as after the last retry. It calls no TMS here.
  const services = createServices({ config: o.config, db: tx, ...(o.tmsFetch ? { tmsFetch: o.tmsFetch } : {}) });
  try {
    for (const id of new Set(writes.flatMap((w) => w.conversation_id ?? []))) await services.engine.onWritesSettled(id);
  } finally {
    services.stop();
  }
  await q.switchTenantKey(tx, tenantId, { hash: keyHash(o.newKey), enc: createCipher(o.config.ENCRYPTION_KEY).encrypt(o.newKey) });
  await q.startImportAgain(tx, tenantId);
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { yes: { type: 'boolean', default: false } } });
  const config = loadConfig(process.env);
  const db = connect(config.DATABASE_URL);
  try {
    await switchKey({ config, db, newKey: (process.env.NEW_TMS_API_KEY ?? '').trim(), yes: values.yes, print: (line) => process.stdout.write(`${line}\n`) });
  } finally {
    await db.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    process.stderr.write(`switch-key failed, nothing was changed: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  });
}
