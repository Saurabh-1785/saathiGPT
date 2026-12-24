// eval/run.ts writes docs/eval-report.md only for a full run: both modes and every set.
// Any other run goes to eval/results/, so it never replaces the full report.
import { describe, expect, it } from 'vitest';
import { reportPath } from '../../eval/run.ts';

const at = new Date('2026-12-24T09:15:00Z');

describe('eval report path', () => {
  it('a full run with the model and every set replaces docs/eval-report.md', () => {
    expect(reportPath({ model: 'sarvam-105b', bothModes: true, allSets: true, at })).toBe('docs/eval-report.md');
  });

  it('a run with only one mode goes to eval/results/', () => {
    expect(reportPath({ model: 'off', bothModes: false, allSets: true, at })).toBe('eval/results/2026-12-24-1445-off.md');
  });

  it('a run with some sets, or without the pack, goes to eval/results/', () => {
    expect(reportPath({ model: 'fake', bothModes: true, allSets: false, at })).toBe('eval/results/2026-12-24-1445-fake.md');
  });
});
