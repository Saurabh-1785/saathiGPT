// Phone hash, TMS key hash and AES-256-GCM encryption. Tokens are added with the chat page.
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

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

// tenants.api_key_hash: sha256 hex of the TMS key, used to find a tenant by its key.
export function keyHash(apiKey: string): string {
  return createHash('sha256').update(apiKey).digest('hex');
}

// AES-256-GCM with ENCRYPTION_KEY. The stored text is base64 of iv (12 bytes), tag (16) and data.
export function createCipher(keyBase64: string) {
  const key = Buffer.from(keyBase64, 'base64');
  return {
    encrypt(text: string): string {
      const iv = randomBytes(12);
      const c = createCipheriv('aes-256-gcm', key, iv);
      const data = Buffer.concat([c.update(text, 'utf8'), c.final()]);
      return Buffer.concat([iv, c.getAuthTag(), data]).toString('base64');
    },
    decrypt(stored: string): string {
      const b = Buffer.from(stored, 'base64');
      const d = createDecipheriv('aes-256-gcm', key, b.subarray(0, 12));
      d.setAuthTag(b.subarray(12, 28));
      return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
    },
  };
}

export type Cipher = ReturnType<typeof createCipher>;

// Console passwords (section 11.7): scrypt with a random salt, saved as scrypt$N$r$p$salt$hash.
// These costs use 16 MB of memory for each check, which fits the small free server.
const SCRYPT = { N: 16_384, r: 8, p: 5 };
const HASH_BYTES = 32;
export const MIN_PASSWORD = 12;

function derive(password: string, salt: Buffer, cost: typeof SCRYPT): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, HASH_BYTES, cost, (error, key) => (error ? reject(error) : resolve(key)));
  });
}

export async function hashPassword(password: string): Promise<string> {
  if (password.length < MIN_PASSWORD) throw new Error(`a password needs at least ${MIN_PASSWORD} characters`);
  const salt = randomBytes(16);
  const hash = await derive(password, salt, SCRYPT);
  return ['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString('base64'), hash.toString('base64')].join('$');
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [name, N, r, p, salt, hash] = stored.split('$');
  const right = Buffer.from(hash ?? '', 'base64');
  if (name !== 'scrypt' || right.length !== HASH_BYTES) return false;
  const given = await derive(password, Buffer.from(salt!, 'base64'), { N: Number(N), r: Number(r), p: Number(p) });
  return timingSafeEqual(given, right);
}
