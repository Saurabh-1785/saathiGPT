// The only place that reads the system time. India has one fixed offset (+05:30)
// and no daylight saving, so Indian dates are the UTC parts of (time + 5 h 30 min).

const IST_OFFSET_MS = 330 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

let source: () => Date = () => new Date();

export function now(): Date {
  return source();
}

export function fixClock(iso: string): void {
  const fixed = Date.parse(iso);
  if (Number.isNaN(fixed)) throw new Error('fixClock: not a date');
  source = () => new Date(fixed);
}

// A clock that starts at `iso` and then runs at normal speed. For flow tests.
export function runClockFrom(iso: string): void {
  const offset = Date.parse(iso) - Date.now();
  if (Number.isNaN(offset)) throw new Error('runClockFrom: not a date');
  source = () => new Date(Date.now() + offset);
}

export function useRealClock(): void {
  source = () => new Date();
}

function shifted(at: Date): Date {
  return new Date(at.getTime() + IST_OFFSET_MS);
}

// Indian calendar date as YYYY-MM-DD.
export function istDate(at: Date = now()): string {
  return shifted(at).toISOString().slice(0, 10);
}

export function istHour(at: Date = now()): number {
  return shifted(at).getUTCHours();
}

// Minutes since Indian midnight, 0 to 1439.
export function istMinutes(at: Date = now()): number {
  const s = shifted(at);
  return s.getUTCHours() * 60 + s.getUTCMinutes();
}

// The next full hour in India, always later than `at`. What waits for it wakes the database together.
export function nextFullHour(at: Date = now()): Date {
  return new Date((Math.floor(shifted(at).getTime() / HOUR_MS) + 1) * HOUR_MS - IST_OFFSET_MS);
}

export function addDays(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
}

// Whole days from one YYYY-MM-DD to another.
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);
}

// 0 is Sunday, 6 is Saturday.
export function weekday(day: string): number {
  return new Date(`${day}T00:00:00Z`).getUTCDay();
}
