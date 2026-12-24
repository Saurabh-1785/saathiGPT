// npm run check-client-ip -- --url=https://YOUR-SERVICE.code.run
//
// Sends requests with a forged X-Forwarded-For to a running app and shows whether they get around its
// three limits. Run it again after a change of host or of TRUSTED_PROXY_HOPS. It prints no address.
// - Each limited route gets 2 empty requests (refused with 400, nothing is made) that forge two
//   different addresses. The second must have one try less than the first.
// - With TMS_WEBHOOK_SECRET set, the app also says how it read this request (src/routes/client-ip.ts).
// A run from a second network must start with its own full limits: visitors do not share one.
import { FORGED_ADDRESS } from '../src/routes/client-ip.ts';

const base = (process.argv.find((a) => a.startsWith('--url='))?.slice(6) ?? process.env.PUBLIC_URL ?? '').replace(/\/+$/, '');
const secret = process.env.TMS_WEBHOOK_SECRET;
const SECOND_FORGED = '198.51.100.1';
let bad = false;

async function left(path: string, forged: string): Promise<{ status: number; left: number; max: number }> {
  const res = await fetch(base + path, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': forged }, body: '{}', signal: AbortSignal.timeout(30_000),
  });
  return { status: res.status, left: Number(res.headers.get('x-ratelimit-remaining') ?? NaN), max: Number(res.headers.get('x-ratelimit-limit') ?? NaN) };
}

for (const [name, path] of [['login', '/api/auth/login'], ['/demo', '/api/demo/conversations'], ['test hooks', '/api/eval/conversations']] as const) {
  const a = await left(path, FORGED_ADDRESS);
  const b = await left(path, SECOND_FORGED);
  const ok = b.left === a.left - 1 || (a.status === 429 && b.status === 429);
  if (!ok) bad = true;
  console.log(`${name}: ${a.left} then ${b.left} of ${a.max} tries left: ${ok ? 'one limit, the forged address is ignored' : 'WRONG, the forged address counts'}`);
}

if (secret) {
  const res = await fetch(`${base}/api/webhooks/tms/${secret}/recent`, { headers: { 'x-forwarded-for': FORGED_ADDRESS }, signal: AbortSignal.timeout(30_000) });
  if (res.ok) {
    const { forwarded } = (await res.json()) as { forwarded: { entries: number; forged_used: boolean; inside_address: boolean } };
    console.log(`the app saw: ${JSON.stringify(forwarded)}`);
    if (forwarded.forged_used || forwarded.inside_address) bad = true;
  } else console.log(`the app's own answer: HTTP ${res.status} (is TMS_WEBHOOK_SECRET the one of this app?)`);
}
process.exitCode = bad ? 1 : 0;
