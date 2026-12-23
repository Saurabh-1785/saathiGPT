import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.ts';

const key = Buffer.alloc(32, 7).toString('base64');

const good = {
  NODE_ENV: 'development',
  PORT: '8080',
  PUBLIC_URL: 'http://localhost:8080',
  DATABASE_URL: 'postgresql://u:p@ep-x.eu-west-2.aws.neon.tech/neondb?sslmode=require',
  TMS_BASE_URL: 'https://d2fx6o52qv8n2b.cloudfront.net',
  TMS_API_KEY: 'tms-key',
  TMS_WEBHOOK_SECRET: 'a'.repeat(32),
  ENCRYPTION_KEY: key,
  PHONE_HASH_KEY: key,
  SESSION_SECRET: key,
  EVAL_HOOKS_ENABLED: 'true',
  LLM_MODEL: 'off',
};

describe('loadConfig', () => {
  it('reads a good environment and fills the defaults', () => {
    const c = loadConfig(good);
    expect(c.PORT).toBe(8080);
    expect(c.EVAL_HOOKS_ENABLED).toBe(true);
    expect(c.TMS_WINDOW_MAX).toBe(28);
    expect(c.TMS_WINDOW_MS).toBe(61000);
    expect(c.TMS_POLL_SHARE).toBe(14);
    expect(c.LLM_DAILY_CAP_INR).toBe(10);
    expect(c.LLM_PRICES_JSON).toEqual({ in: 10, cached: 0.25, out: 25 });
    expect(c.PILOT_BRANDS).toEqual(['boAt', 'Mamaearth', 'Plum']);
    expect(c.SLOT_CLOSE_MORNING).toBe(9);
    expect(c.SYNC_ENABLED).toBe(true);
  });

  it('names every missing variable', () => {
    expect(() => loadConfig({})).toThrow(/DATABASE_URL[\s\S]*TMS_API_KEY/);
  });

  it('refuses the Neon pooler host', () => {
    const bad = { ...good, DATABASE_URL: 'postgresql://u:p@ep-x-pooler.eu-west-2.aws.neon.tech/db' };
    expect(() => loadConfig(bad)).toThrow(/DATABASE_URL/);
  });

  it('refuses a secret that is not 32 bytes of base64', () => {
    expect(() => loadConfig({ ...good, ENCRYPTION_KEY: 'fake' })).toThrow(/ENCRYPTION_KEY/);
  });

  it('never puts a secret value in the error', () => {
    const secret = 'postgresql://user:VerySecret99@ep-x-pooler.neon.tech/db';
    try {
      loadConfig({ ...good, DATABASE_URL: secret, SESSION_SECRET: 'hunter2hunter2' });
      expect.unreachable();
    } catch (e) {
      const msg = String((e as Error).message);
      expect(msg).not.toContain('VerySecret99');
      expect(msg).not.toContain('hunter2');
    }
  });

  it('needs a Sarvam key when a Sarvam model is chosen', () => {
    expect(() => loadConfig({ ...good, LLM_MODEL: 'sarvam-105b-conversations' })).toThrow(/SARVAM_API_KEY/);
    const c = loadConfig({ ...good, LLM_MODEL: 'sarvam-105b-conversations', SARVAM_API_KEY: 'k' });
    expect(c.LLM_MODEL).toBe('sarvam-105b-conversations');
  });

  it('refuses FAKE_NOW in production', () => {
    expect(() => loadConfig({ ...good, NODE_ENV: 'production', FAKE_NOW: '2026-12-23T10:00:00+05:30' })).toThrow(/FAKE_NOW/);
    expect(loadConfig({ ...good, FAKE_NOW: '2026-12-23T10:00:00+05:30' }).FAKE_NOW).toBe('2026-12-23T10:00:00+05:30');
  });

  it('fills fake values with --warm, so the build needs no secrets', () => {
    const c = loadConfig({}, { warm: true });
    expect(c.PORT).toBe(8080);
    expect(c.LLM_MODEL).toBe('off');
  });
});
