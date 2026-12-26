// Address and pincode checks (section 8.5), in order; the first failure wins.
// Pure: the caller asks the TMS (GET /v1/pincodes) and passes whether it is served.

export const isPincode = (text: string): boolean => /^[1-9]\d{5}$/.test(text);
export const NOT_A_PINCODE = 'A pincode has 6 digits and does not start with 0.';

export type PinCheck = 'ok' | 'unchecked' | 'pin.wrong_length' | 'pin.other_city' | 'pin.not_served';

// First 3 digits per city: the pack prefix, then outskirts (marked "please verify" in the spec).
const CITY_PREFIXES: Record<string, string[]> = {
  mumbai: ['400'],
  delhi: ['110'],
  bengaluru: ['560', '562'],
  jaipur: ['302', '303'],
  pune: ['411', '412'],
  coimbatore: ['641', '642'],
  lucknow: ['226', '227'],
  hyderabad: ['500', '501'],
  chennai: ['600', '603'],
  patna: ['800', '801'],
};
const CITY_NAMES: Record<string, string> = { bangalore: 'bengaluru' };

function prefixesFor(city: string): string[] | undefined {
  const key = city.trim().toLowerCase();
  return CITY_PREFIXES[CITY_NAMES[key] ?? key];
}

// `city` is always the NDR's city, never one the customer typed.
// `served`: the TMS answer, or 'unknown' when the TMS could not answer. Then the "yes" may go
// ahead, and the write runs the check again first; the address is never written before it passes.
export function checkPincode(pin: string, city: string, served: boolean | 'unknown'): PinCheck {
  if (!isPincode(pin)) return 'pin.wrong_length';
  const prefixes = prefixesFor(city);
  if (prefixes && !prefixes.includes(pin.slice(0, 3))) return 'pin.other_city';
  if (served === 'unknown') return 'unchecked';
  return served ? 'ok' : 'pin.not_served';
}

// What to do after a failed check, given how often the same failure happened before in this chat.
export function pinFailureAction(
  failure: 'pin.wrong_length' | 'pin.other_city' | 'pin.not_served',
  timesBefore: number,
): { action: 'retry' } | { action: 'handoff'; reason: 'pincode_city' | 'pincode_unserviceable' } {
  if (failure === 'pin.wrong_length' || timesBefore < 1) return { action: 'retry' };
  return { action: 'handoff', reason: failure === 'pin.other_city' ? 'pincode_city' : 'pincode_unserviceable' };
}

// Check 4. An empty landmark means the customer said there is none, so it counts as given.
export function missingAddressParts(a: { line1?: string; landmark?: string; pincode?: string }): ('line1' | 'landmark' | 'pincode')[] {
  const missing: ('line1' | 'landmark' | 'pincode')[] = [];
  if (!a.line1) missing.push('line1');
  if (a.landmark === undefined) missing.push('landmark');
  if (!a.pincode) missing.push('pincode');
  return missing;
}
