// npm run register-webhook: registers our webhook with the TMS once (section 9.3, step 10 of 16.4).
//
//   npm run register-webhook              our own key (TMS_API_KEY), PUBLIC_URL of the live app
//   npm run register-webhook -- --probe   the probe tenant (TMS_PROBE_KEY or .cache/probe-key), for check 12
//   add --url=https://... when PUBLIC_URL in .env is not the live app
//
// The URL holds TMS_WEBHOOK_SECRET, so it is never printed. The Idempotency-Key comes from the URL,
// so running the script again does not register a second webhook.
// With --probe the live app logs the field names of each call (webhook_received), but it fetches
// AWBs from our own tenant only, so a probe NDR is not started.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { createTmsClient, type TmsClient, type TmsTenant } from '../src/tms/client.ts';
import { Limiter } from '../src/tms/limiter.ts';

export async function registerWebhook(o: { tms: TmsClient; tenant: TmsTenant; publicUrl: string; secret: string }): Promise<string> {
  const base = o.publicUrl.replace(/\/+$/, '');
  if (!base.startsWith('https://')) throw new Error('PUBLIC_URL must start with https://');
  const url = `${base}/api/webhooks/tms/${o.secret}`;
  const key = `webhook-${createHash('sha256').update(url).digest('hex').slice(0, 32)}`;
  await o.tms.registerWebhook(o.tenant, url, key);
  return `${base}/api/webhooks/tms/[secret]`;
}

async function main(): Promise<void> {
  const probe = process.argv.includes('--probe');
  const need = (name: string) => {
    const v = process.env[name];
    if (!v) throw new Error(`${name} is not set`);
    return v;
  };
  const env = process.env.TMS_PROBE_KEY;
  const probeKey = env && env !== 'fake' ? env : existsSync('.cache/probe-key') ? readFileSync('.cache/probe-key', 'utf8').trim() : '';
  if (probe && !probeKey) throw new Error('no probe key: set TMS_PROBE_KEY or run npm run probe once');
  const apiKey = probe ? probeKey : need('TMS_API_KEY');
  const publicUrl = process.argv.find((a) => a.startsWith('--url='))?.slice(6) ?? need('PUBLIC_URL');
  const tms = createTmsClient({ baseUrl: need('TMS_BASE_URL'), timeoutMs: 10_000 });
  const tenant: TmsTenant = { apiKey, limiter: new Limiter({ max: 28, windowMs: 61_000, pollShare: 14 }) };
  const shown = await registerWebhook({ tms, tenant, publicUrl, secret: need('TMS_WEBHOOK_SECRET') });
  process.stdout.write(`registered for the ${probe ? 'probe' : 'own'} tenant: ${shown}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    process.stderr.write(`register-webhook failed: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  });
}
