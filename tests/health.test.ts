import { describe, expect, it } from 'vitest';
import { buildServer } from '../src/server.ts';

describe('GET /health', () => {
  it('answers ok with version and uptime', async () => {
    const app = buildServer();
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.ok).toBe(true);
    expect(body.version).toBe('1.0.0');
    expect(Number.isInteger(body.uptime_s)).toBe(true);
    await app.close();
  });

  it('returns 404 for anything else', async () => {
    const app = buildServer();
    const res = await app.inject({ method: 'GET', url: '/nothing' });
    expect(res.statusCode).toBe(404);
    await app.close();
  });
});
