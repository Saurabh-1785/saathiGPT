// Phone hashing. Encryption, key hashes and tokens are added with the tasks that need them.
import { createHmac } from 'node:crypto';

// The last 10 digits of an Indian mobile number in its usual forms, or null.
export function normalPhone(phone: string): string | null {
  const d = phone.replace(/\D/g, '');
  if (d.length === 10) return d;
  if (d.length === 12 && d.startsWith('91')) return d.slice(2);
  if (d.length === 11 && d.startsWith('0')) return d.slice(1);
  return null;
}

// phone_hash: HMAC-SHA256 of the 10 digits, so one STOP covers every shipment of that person.
// A phone in SHARED_TEST_PHONES is the one number every sandbox NDR shares (section 3.6),
// so there each AWB counts as a different customer: the hash covers the phone and the AWB.
export function createPhoneHasher(keyBase64: string, sharedPhones: string[]) {
  const key = Buffer.from(keyBase64, 'base64');
  const shared = new Set(sharedPhones.map(normalPhone).filter((p): p is string => p !== null));
  return (phone: string, awb: string): string | null => {
    const digits = normalPhone(phone);
    if (!digits) return null;
    const input = shared.has(digits) ? `${digits}:${awb}` : digits;
    return createHmac('sha256', key).update(input).digest('hex');
  };
}
