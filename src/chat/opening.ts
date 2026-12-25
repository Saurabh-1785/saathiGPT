// The first message of a chat (section 6.3), in one language. The engine sends it, and the Brands page
// shows it as a preview, so both always have the same text.
import { ADDRESS_PROBLEM, type Lang, renderOpening, type TemplateKey, type Tone } from './templates.ts';

export type Opening = {
  reason: string; remark: string | null; lang: Lang; name: string; brand: string; item: string | null; cod: number | null; tone: Tone;
  // The brand allows online payment (section 8.11).
  prepaid: boolean;
};

const firstName = (name: string) => name.trim().split(/\s+/)[0] ?? name;

function openingKey(reason: string, remark: string | null): TemplateKey {
  if (reason === 'FUTURE_DELIVERY_REQUESTED') return 'open.future';
  if (reason === 'ADDRESS_ISSUE') return 'open.address';
  if (reason === 'COD_NOT_READY') return 'open.cod';
  if (reason === 'CUSTOMER_REFUSED') return /not ordered/i.test(remark ?? '') ? 'open.not_ordered' : 'open.refused';
  return 'open.not_reachable';
}

function addressProblem(remark: string | null): keyof typeof ADDRESS_PROBLEM {
  if (/pincode/i.test(remark ?? '')) return 'pincode_mismatch';
  if (/landmark|locate/i.test(remark ?? '')) return 'landmark_needed';
  return 'house_missing';
}

export function openingText(o: Opening): { key: TemplateKey; text: string } {
  const key = openingKey(o.reason, o.remark);
  const vars = {
    name: firstName(o.name), brand: o.brand, item: o.item ?? o.brand, cod: String(o.cod ?? ''),
    address_problem: ADDRESS_PROBLEM[addressProblem(o.remark)][o.lang],
  };
  return { key, text: renderOpening(key, o.lang, vars, { tone: o.tone, prepaid: o.prepaid, unknownReason: o.reason === 'OTHER' }) };
}
