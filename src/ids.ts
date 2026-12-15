import { randomBytes, createHash } from 'node:crypto';

const ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz'; // Crockford-ish base32, no I/l/u

/** Time-sortable unique id: base32(timestamp ms, 8 chars) + 14 random chars. */
export function newId(prefix = ''): string {
  const t = Date.now().toString(36).padStart(7, '0');
  let rand = '';
  const bytes = randomBytes(10);
  for (const b of bytes) rand += ALPHABET[b % 32];
  return prefix ? `${prefix}_${t}${rand}` : `${t}${rand}`;
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

export function sha256(s: string): string {
  return createHash('sha256').update(s).digest('hex');
}