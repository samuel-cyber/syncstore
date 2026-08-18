/**
 * Password hashing — scrypt, from `node:crypto`. No dependencies.
 *
 * Plaintext passwords are never stored, logged, or returned. Only the encoded
 * digest below ever reaches the database.
 *
 * Encoding is self-describing:
 *
 *     scrypt$<N>$<r>$<p>$<salt-base64>$<hash-base64>
 *
 * so the cost parameters can be raised later without invalidating existing
 * hashes — `verifyPassword` reads them back from the stored string rather than
 * assuming today's values.
 */
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

/** Current cost parameters. N=16384 needs ~16MB, inside Node's 32MB default. */
const DEFAULT_PARAMS = { N: 16_384, r: 8, p: 1 } as const;
const KEY_LENGTH = 64;
const SALT_LENGTH = 16;
const SCHEME = 'scrypt';

export type ScryptParams = { N: number; r: number; p: number };

function derive(password: string, salt: Buffer, params: ScryptParams): Buffer {
  return scryptSync(password.normalize('NFKC'), salt, KEY_LENGTH, {
    N: params.N,
    r: params.r,
    p: params.p,
    // scrypt needs 128 * N * r * p bytes; ask for a little headroom.
    maxmem: 256 * params.N * params.r * params.p,
  });
}

function encode(salt: Buffer, hash: Buffer, params: ScryptParams): string {
  return [
    SCHEME,
    params.N,
    params.r,
    params.p,
    salt.toString('base64'),
    hash.toString('base64'),
  ].join('$');
}

/** Hashes a password with a fresh random salt. Use this at runtime. */
export function hashPassword(password: string): string {
  return hashPasswordWithSalt(password, randomBytes(SALT_LENGTH));
}

/**
 * Hashes with a caller-supplied salt.
 *
 * Exists so the demo seed can stay byte-identical across runs (it derives a
 * fixed salt per user). Never use a predictable salt for a real account.
 */
export function hashPasswordWithSalt(password: string, salt: Buffer | string): string {
  const saltBuffer = typeof salt === 'string' ? Buffer.from(salt, 'utf8') : salt;
  return encode(saltBuffer, derive(password, saltBuffer, DEFAULT_PARAMS), DEFAULT_PARAMS);
}

/**
 * A syntactically valid hash of an unguessable value.
 *
 * Verified against when an email does not exist, so a login attempt for an
 * unknown user costs the same work as one for a known user. Without this,
 * response timing reveals which emails are registered.
 */
export const DUMMY_PASSWORD_HASH = hashPasswordWithSalt(
  randomBytes(32).toString('hex'),
  randomBytes(SALT_LENGTH),
);

/**
 * Constant-time password check. Returns false for malformed stored hashes
 * rather than throwing, so a corrupt row cannot crash the login path.
 */
export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== SCHEME) return false;

  const N = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  const saltPart = parts[4];
  const hashPart = parts[5];
  if (!Number.isInteger(N) || !Number.isInteger(r) || !Number.isInteger(p)) return false;
  if (N <= 1 || r < 1 || p < 1) return false;
  if (!saltPart || !hashPart) return false;

  // Refuse absurd parameters from a tampered row rather than allocating GBs.
  if (N > 1 << 20 || r > 32 || p > 16) return false;

  const salt = Buffer.from(saltPart, 'base64');
  const expected = Buffer.from(hashPart, 'base64');
  if (salt.length === 0 || expected.length === 0) return false;

  let actual: Buffer;
  try {
    actual = derive(password, salt, { N, r, p });
  } catch {
    return false;
  }
  if (actual.length !== expected.length) return false;
  return timingSafeEqual(actual, expected);
}
