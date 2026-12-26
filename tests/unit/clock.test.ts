import { afterEach, describe, expect, it } from 'vitest';
import { addDays, fixClock, istDate, istHour, istMinutes, nextFullHour, now, runClockFrom, useRealClock, weekday } from '../../src/clock.ts';

afterEach(() => useRealClock());

describe('clock', () => {
  it('can be fixed for tests', () => {
    fixClock('2026-12-23T10:00:00+05:30');
    expect(now().toISOString()).toBe('2026-12-23T04:30:00.000Z');
  });

  it('can start at a fixed time and keep running', async () => {
    runClockFrom('2026-12-23T10:00:00+05:30');
    const a = now().getTime();
    await new Promise((r) => setTimeout(r, 20));
    const b = now().getTime();
    expect(a - Date.parse('2026-12-23T04:30:00Z')).toBeLessThan(50);
    expect(b).toBeGreaterThan(a);
  });

  it('gives the Indian date, not the UTC date', () => {
    fixClock('2026-12-23T23:30:00+05:30');
    expect(now().toISOString().slice(0, 10)).toBe('2026-12-23');
    expect(istDate()).toBe('2026-12-23');
    fixClock('2026-12-24T00:10:00+05:30');
    expect(now().toISOString().slice(0, 10)).toBe('2026-12-23');
    expect(istDate()).toBe('2026-12-24');
    expect(istHour()).toBe(0);
  });

  it('gives the Indian hour', () => {
    fixClock('2026-12-23T10:00:00+05:30');
    expect(istHour()).toBe(10);
    expect(istHour(new Date('2026-12-23T18:29:00Z'))).toBe(23);
  });

  it('gives minutes since Indian midnight', () => {
    expect(istMinutes(new Date('2026-12-23T03:29:00Z'))).toBe(8 * 60 + 59);
    expect(istMinutes(new Date('2026-12-23T18:30:00Z'))).toBe(0);
  });

  it('gives the next full hour in India, always a later one', () => {
    const next = (iso: string) => nextFullHour(new Date(iso)).getTime();
    expect(next('2026-12-23T10:00:01+05:30')).toBe(Date.parse('2026-12-23T11:00:00+05:30'));
    expect(next('2026-12-23T10:59:59.999+05:30')).toBe(Date.parse('2026-12-23T11:00:00+05:30'));
    expect(next('2026-12-23T11:00:00+05:30')).toBe(Date.parse('2026-12-23T12:00:00+05:30'));
    expect(next('2026-12-23T23:20:00+05:30')).toBe(Date.parse('2026-12-24T00:00:00+05:30'));
  });

  it('adds days across months and years', () => {
    expect(addDays('2026-12-23', 3)).toBe('2026-12-26');
    expect(addDays('2026-12-30', 3)).toBe('2027-01-02');
    expect(addDays('2027-02-28', 1)).toBe('2027-03-01');
  });

  it('knows the weekday, Sunday is 0', () => {
    expect(weekday('2026-12-23')).toBe(3);
    expect(weekday('2026-12-27')).toBe(0);
    expect(weekday('2026-12-26')).toBe(6);
  });
});
