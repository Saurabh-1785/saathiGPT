// scripts/register-webhook.ts against the fake TMS.
import { describe, expect, it } from 'vitest';
import { registerWebhook } from '../../scripts/register-webhook.ts';
import { createTmsClient } from '../../src/tms/client.ts';
import { Limiter } from '../../src/tms/limiter.ts';
import { FakeTms } from '../fake-tms.ts';

const SECRET = 'q'.repeat(40);

function setup() {
  const fake = new FakeTms();
  fake.addTenant('own');
  const tms = createTmsClient({ baseUrl: fake.baseUrl, timeoutMs: 1000, fetch: fake.fetch });
  const tenant = { apiKey: 'own', limiter: new Limiter({ max: 28, windowMs: 61_000, pollShare: 14 }) };
  return { fake, tms, tenant };
}

describe('register-webhook', () => {
  it('registers our webhook URL once, with the same Idempotency-Key on every run, and never shows the secret', async () => {
    const { fake, tms, tenant } = setup();
    const first = await registerWebhook({ tms, tenant, publicUrl: 'https://ndr.example.run/', secret: SECRET });
    await registerWebhook({ tms, tenant, publicUrl: 'https://ndr.example.run', secret: SECRET });

    const calls = fake.requests.filter((r) => r.method === 'POST' && r.path === '/v1/webhooks');
    expect(calls).toHaveLength(2);
    expect(calls[0]!.idem).toBeTruthy();
    expect(calls[1]!.idem).toBe(calls[0]!.idem);
    expect(first).toBe('https://ndr.example.run/api/webhooks/tms/[secret]');
    expect(first).not.toContain(SECRET);
  });

  it('refuses a URL that is not https', async () => {
    const { fake, tms, tenant } = setup();
    await expect(registerWebhook({ tms, tenant, publicUrl: 'http://localhost:8080', secret: SECRET })).rejects.toThrow('https');
    expect(fake.requests).toHaveLength(0);
  });
});
