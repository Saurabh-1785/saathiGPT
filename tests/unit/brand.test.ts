// Section 8.11: brand rules.
import { describe, expect, it } from 'vitest';
import { allowsAction, DEFAULT_BRAND, type BrandRules } from '../../src/rules/brand.ts';

const noPrepaid: BrandRules = { ...DEFAULT_BRAND, allowedActions: ['reattempt', 'address', 'rto'] };

describe('brand rules', () => {
  it('allows every action by default', () => {
    for (const a of ['reattempt', 'address', 'prepaid', 'rto'] as const) expect(allowsAction(DEFAULT_BRAND, a)).toBe(true);
  });

  it('refuses an action the brand does not allow', () => {
    expect(allowsAction(noPrepaid, 'prepaid')).toBe(false);
    expect(allowsAction(noPrepaid, 'reattempt')).toBe(true);
  });

  it('has no setting that could allow a refund or a discount', () => {
    expect(Object.keys(DEFAULT_BRAND).join(' ')).not.toMatch(/refund|discount|cashback/i);
    expect(allowsAction(DEFAULT_BRAND, 'refund' as never)).toBe(false);
  });
});
