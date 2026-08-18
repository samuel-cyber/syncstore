/**
 * Sessions — HMAC-signed, stateless, httpOnly cookie.
 *
 * WHY NO ROLE IN THE TOKEN
 * ------------------------
 * The token carries only a user id and timestamps. The role is read from the
 * database on every request (see `service.ts`). That makes "never trust a
 * client-provided role" structural rather than a rule someone has to remember:
 * there is no role in the cookie to trust. It also means a role change or a
 * deactivated account takes effect on the very next request instead of when the
 * cookie expires.
 *
 * WHY STATELESS
 * -------------
 * A server-side session table would mean a schema migration, and Phase 1 is not
 * to be redesigned. An HMAC-signed cookie needs no storage and is what
 * `docs/ARCHITECTURE.md` §A.3 specifies. The trade-off is that individual
 * sessions cannot be revoked before expiry; deactivating the user (`is_active`)
 * is the revocation path, and it is checked on every request.
 *
 * Token format:  base64url(payload-json) "." base64url(hmac-sha256)
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import process from 'node:process';

export const SESSION_COOKIE_NAME = 'syncstore_session';

/** One working shift. Long enough for a demo, short enough to matter. */
export const SESSION_TTL_SECONDS = 12 * 60 * 60;

const TOKEN_VERSION = 1;
const MIN_SECRET_LENGTH = 32;

export type SessionPayload = {
  /** Token format version, so the format can change without silent breakage. */
  v: number;
  /** Subject: the user id. */
  sub: string;
  /** Issued at, epoch seconds. */
  iat: number;
  /** Expires at, epoch seconds. */
  exp: number;
};

/**
 * The signing secret.
 *
 * Read lazily so importing this module never throws — tests and scripts that do
 * not touch sessions should not need it configured.
 */
export function sessionSecret(): string {
  const secret = process.env.SESSION_SECRET;
  if (!secret || secret.length < MIN_SECRET_LENGTH) {
    throw new Error(
      `SESSION_SECRET must be set to at least ${MIN_SECRET_LENGTH} characters. ` +
        'Copy .env.example to .env, or generate one with: ' +
        "node -e \"console.log(require('node:crypto').randomBytes(48).toString('base64url'))\"",
    );
  }
  return secret;
}

const b64url = (input: Buffer | string): string =>
  (typeof input === 'string' ? Buffer.from(input, 'utf8') : input).toString('base64url');

function sign(payloadSegment: string, secret: string): Buffer {
  return createHmac('sha256', secret).update(payloadSegment).digest();
}

/** Issues a signed token for a user. */
export function createSessionToken(
  userId: string,
  options?: { now?: Date; ttlSeconds?: number; secret?: string },
): { token: string; expiresAt: Date; issuedAt: Date } {
  const secret = options?.secret ?? sessionSecret();
  const nowMs = (options?.now ?? new Date()).getTime();
  const iat = Math.floor(nowMs / 1000);
  const exp = iat + (options?.ttlSeconds ?? SESSION_TTL_SECONDS);

  const payload: SessionPayload = { v: TOKEN_VERSION, sub: userId, iat, exp };
  const payloadSegment = b64url(JSON.stringify(payload));
  const token = `${payloadSegment}.${b64url(sign(payloadSegment, secret))}`;

  return { token, issuedAt: new Date(iat * 1000), expiresAt: new Date(exp * 1000) };
}

export type VerifyResult =
  | { ok: true; payload: SessionPayload }
  | { ok: false; reason: 'malformed' | 'bad-signature' | 'expired' };

/**
 * Verifies a token's signature and expiry. Never throws on bad input — a
 * malformed cookie from a client is expected traffic, not an exception.
 */
export function verifySessionToken(
  token: string | undefined | null,
  options?: { now?: Date; secret?: string },
): VerifyResult {
  if (!token) return { ok: false, reason: 'malformed' };

  const parts = token.split('.');
  if (parts.length !== 2) return { ok: false, reason: 'malformed' };
  const [payloadSegment, signatureSegment] = parts;
  if (!payloadSegment || !signatureSegment) return { ok: false, reason: 'malformed' };

  let secret: string;
  try {
    secret = options?.secret ?? sessionSecret();
  } catch {
    // A missing secret must not look like a valid session.
    return { ok: false, reason: 'bad-signature' };
  }

  const provided = Buffer.from(signatureSegment, 'base64url');
  const expected = sign(payloadSegment, secret);
  // Length check first: timingSafeEqual throws on a length mismatch.
  if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
    return { ok: false, reason: 'bad-signature' };
  }

  let payload: SessionPayload;
  try {
    payload = JSON.parse(Buffer.from(payloadSegment, 'base64url').toString('utf8'));
  } catch {
    return { ok: false, reason: 'malformed' };
  }

  if (
    payload?.v !== TOKEN_VERSION ||
    typeof payload.sub !== 'string' ||
    payload.sub.length === 0 ||
    typeof payload.exp !== 'number' ||
    typeof payload.iat !== 'number'
  ) {
    return { ok: false, reason: 'malformed' };
  }

  const nowSeconds = Math.floor((options?.now ?? new Date()).getTime() / 1000);
  if (nowSeconds >= payload.exp) return { ok: false, reason: 'expired' };

  return { ok: true, payload };
}

// ---------------------------------------------------------------------------
// Cookies. Hand-rolled rather than adding a dependency for ~30 lines.
// ---------------------------------------------------------------------------

export type CookieOptions = {
  maxAgeSeconds?: number;
  secure?: boolean;
  path?: string;
  sameSite?: 'Strict' | 'Lax' | 'None';
};

/**
 * Builds a `Set-Cookie` value for the session.
 *
 * HttpOnly    — script cannot read the token, so XSS cannot exfiltrate it.
 * SameSite=Lax— blocks the cross-site request forgery cases that matter here
 *               while still surviving ordinary top-level navigation.
 * Secure      — on by default outside development.
 */
export function serializeSessionCookie(token: string, options?: CookieOptions): string {
  const secure = options?.secure ?? process.env.NODE_ENV === 'production';
  const parts = [
    `${SESSION_COOKIE_NAME}=${token}`,
    `Path=${options?.path ?? '/'}`,
    'HttpOnly',
    `SameSite=${options?.sameSite ?? 'Lax'}`,
    `Max-Age=${options?.maxAgeSeconds ?? SESSION_TTL_SECONDS}`,
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

/** Builds the `Set-Cookie` value that clears the session. */
export function serializeSessionClearCookie(options?: CookieOptions): string {
  const secure = options?.secure ?? process.env.NODE_ENV === 'production';
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    `Path=${options?.path ?? '/'}`,
    'HttpOnly',
    `SameSite=${options?.sameSite ?? 'Lax'}`,
    'Max-Age=0',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

/** Parses a `Cookie` request header into a map. Tolerant of malformed input. */
export function parseCookieHeader(header: string | undefined | null): Map<string, string> {
  const jar = new Map<string, string>();
  if (!header) return jar;
  for (const pair of header.split(';')) {
    const index = pair.indexOf('=');
    if (index < 1) continue;
    const name = pair.slice(0, index).trim();
    if (!name) continue;
    const value = pair.slice(index + 1).trim();
    if (!jar.has(name)) jar.set(name, value);
  }
  return jar;
}

/** Pulls the session token out of a `Cookie` header. */
export function readSessionTokenFromCookieHeader(
  header: string | undefined | null,
): string | undefined {
  return parseCookieHeader(header).get(SESSION_COOKIE_NAME) || undefined;
}
