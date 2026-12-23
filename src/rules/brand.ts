// Brand rules (section 8.11). A brand can switch actions and languages off; no setting exists
// that could allow a refund or a discount.

export type Action = 'reattempt' | 'address' | 'prepaid' | 'rto';

export type BrandRules = {
  tone: 'friendly' | 'formal';
  allowedActions: Action[];
  languages: string[];
  remindAfterMin: number;
  handoffAfterMin: number;
};

export const DEFAULT_BRAND: BrandRules = {
  tone: 'friendly',
  allowedActions: ['reattempt', 'address', 'prepaid', 'rto'],
  languages: ['en', 'hinglish', 'hi', 'ta'],
  remindAfterMin: 60,
  handoffAfterMin: 60,
};

// An action the brand does not allow is not offered; if the customer asks for it, a person decides.
export function allowsAction(brand: Pick<BrandRules, 'allowedActions'>, action: Action): boolean {
  return brand.allowedActions.includes(action);
}
