/**
 * Auth primitives — password hashing, session signing, cookies, permissions.
 *
 * Pure: no database, no environment. Every session call passes an explicit
 * secret so this file runs under `npm run test:unit` with nothing configured.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DUMMY_PASSWORD_HASH,
  hashPassword,
  hashPasswordWithSalt,
  verifyPassword,
} from '../../src/auth/password.ts';
import {
  adminOnlyPermissions,
  permissionsForRole,
  PERMISSIONS,
  roleHasPermission,
} from '../../src/auth/permissions.ts';
import {
  createSessionToken,
  parseCookieHeader,
  readSessionTokenFromCookieHeader,
  SESSION_COOKIE_NAME,
  serializeSessionClearCookie,
  serializeSessionCookie,
  verifySessionToken,
} from '../../src/auth/session.ts';

const SECRET = 'test-secret-that-is-definitely-long-enough-1234567890';

// ---------------------------------------------------------------------------
// Passwords
// ---------------------------------------------------------------------------

test('a hash never contains the plaintext password', () => {
  const hash = hashPassword('demo1234');
  assert.ok(!hash.includes('demo1234'));
  assert.match(hash, /^scrypt\$\d+\$\d+\$\d+\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/);
});

test('the correct password verifies and a wrong one does not', () => {
  const hash = hashPassword('correct horse battery staple');
  assert.equal(verifyPassword('correct horse battery staple', hash), true);
  assert.equal(verifyPassword('Correct horse battery staple', hash), false);
  assert.equal(verifyPassword('', hash), false);
  assert.equal(verifyPassword('correct horse battery stapl', hash), false);
});

test('the same password hashes differently every time (random salt)', () => {
  assert.notEqual(hashPassword('demo1234'), hashPassword('demo1234'));
});

test('a fixed salt makes hashing reproducible, for seeding only', () => {
  const a = hashPasswordWithSalt('demo1234', 'syncstore-demo-salt:admin@syncstore.local');
  const b = hashPasswordWithSalt('demo1234', 'syncstore-demo-salt:admin@syncstore.local');
  assert.equal(a, b);
  assert.equal(verifyPassword('demo1234', a), true);
  // Different salt key => different hash, so seeded users never share a salt.
  assert.notEqual(a, hashPasswordWithSalt('demo1234', 'syncstore-demo-salt:operator@syncstore.local'));
});

test('a malformed or tampered stored hash fails closed instead of throwing', () => {
  for (const bad of [
    '',
    'not-a-hash',
    'scrypt$16384$8$1$onlyfourparts',
    'bcrypt$16384$8$1$c2FsdA==$aGFzaA==',
    'scrypt$0$8$1$c2FsdA==$aGFzaA==',
    'scrypt$16384$8$1$$aGFzaA==',
    'scrypt$99999999$8$1$c2FsdA==$aGFzaA==', // absurd cost must not be attempted
  ]) {
    assert.equal(verifyPassword('demo1234', bad), false, `should reject: ${bad}`);
  }
});

test('the dummy hash is a real hash that no password matches', () => {
  assert.match(DUMMY_PASSWORD_HASH, /^scrypt\$/);
  assert.equal(verifyPassword('demo1234', DUMMY_PASSWORD_HASH), false);
});

// ---------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------

test('a freshly issued token verifies and carries only the user id', () => {
  const now = new Date('2026-08-18T09:00:00.000Z');
  const { token } = createSessionToken('user-1', { now, secret: SECRET });

  const result = verifySessionToken(token, { now, secret: SECRET });
  assert.equal(result.ok, true);
  assert.ok(result.ok);
  assert.equal(result.payload.sub, 'user-1');

  // No role in the payload: there is nothing role-shaped for a client to forge.
  const decoded = JSON.parse(
    Buffer.from(token.split('.')[0] ?? '', 'base64url').toString('utf8'),
  ) as Record<string, unknown>;
  assert.deepEqual(Object.keys(decoded).sort(), ['exp', 'iat', 'sub', 'v']);
});

test('a token signed with another secret is rejected', () => {
  const now = new Date('2026-08-18T09:00:00.000Z');
  const { token } = createSessionToken('user-1', { now, secret: SECRET });
  const result = verifySessionToken(token, { now, secret: `${SECRET}-different` });
  assert.equal(result.ok, false);
  assert.ok(!result.ok);
  assert.equal(result.reason, 'bad-signature');
});

test('editing the payload invalidates the signature', () => {
  const now = new Date('2026-08-18T09:00:00.000Z');
  const { token } = createSessionToken('user-1', { now, secret: SECRET });
  const signature = token.split('.')[1];

  // Re-point the session at a different user, keeping the original signature.
  const forgedPayload = Buffer.from(
    JSON.stringify({ v: 1, sub: 'user-2', iat: 1, exp: 9_999_999_999 }),
  ).toString('base64url');

  const result = verifySessionToken(`${forgedPayload}.${signature}`, { now, secret: SECRET });
  assert.equal(result.ok, false);
  assert.ok(!result.ok);
  assert.equal(result.reason, 'bad-signature');
});

test('a token is rejected once it expires', () => {
  const issuedAt = new Date('2026-08-18T09:00:00.000Z');
  const { token, expiresAt } = createSessionToken('user-1', {
    now: issuedAt,
    ttlSeconds: 60,
    secret: SECRET,
  });

  const justBefore = new Date(expiresAt.getTime() - 1000);
  assert.equal(verifySessionToken(token, { now: justBefore, secret: SECRET }).ok, true);

  const atExpiry = verifySessionToken(token, { now: expiresAt, secret: SECRET });
  assert.equal(atExpiry.ok, false);
  assert.ok(!atExpiry.ok);
  assert.equal(atExpiry.reason, 'expired');
});

test('garbage input is reported as malformed, never thrown', () => {
  for (const bad of [undefined, null, '', 'nodot', 'a.b.c']) {
    const result = verifySessionToken(bad, { secret: SECRET });
    assert.equal(result.ok, false);
  }
});

// ---------------------------------------------------------------------------
// Cookies
// ---------------------------------------------------------------------------

test('the session cookie is HttpOnly, SameSite and path-scoped', () => {
  const cookie = serializeSessionCookie('token-value', { secure: true });
  assert.match(cookie, new RegExp(`^${SESSION_COOKIE_NAME}=token-value`));
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Lax/);
  assert.match(cookie, /Path=\//);
  assert.match(cookie, /Secure/);
});

test('the clearing cookie expires immediately', () => {
  const cookie = serializeSessionClearCookie({ secure: false });
  assert.match(cookie, /Max-Age=0/);
  assert.match(cookie, /HttpOnly/);
  assert.ok(!cookie.includes('Secure'));
});

test('the session token is read back out of a Cookie header', () => {
  const header = `theme=dark; ${SESSION_COOKIE_NAME}=abc.def; other=1`;
  assert.equal(readSessionTokenFromCookieHeader(header), 'abc.def');
  assert.equal(readSessionTokenFromCookieHeader('theme=dark'), undefined);
  assert.equal(readSessionTokenFromCookieHeader(undefined), undefined);
  // Malformed pairs are skipped rather than throwing.
  assert.equal(parseCookieHeader('=novalue; ;  ; a=b').get('a'), 'b');
});

// ---------------------------------------------------------------------------
// Permissions
// ---------------------------------------------------------------------------

test('ADMIN holds every permission', () => {
  assert.equal(permissionsForRole('ADMIN').length, PERMISSIONS.length);
  for (const permission of PERMISSIONS) {
    assert.equal(roleHasPermission('ADMIN', permission), true, permission);
  }
});

test('OPERATOR holds the operational permissions and none of the restricted ones', () => {
  for (const allowed of [
    'customer:read',
    'transaction:read',
    'transaction:write',
    'payment:read',
    'exception:read',
    'exception:open',
    'report:read',
  ] as const) {
    assert.equal(roleHasPermission('OPERATOR', allowed), true, `should allow ${allowed}`);
  }

  for (const denied of [
    'customer:write',
    'payment:allocate',
    'exception:resolve',
    'adjustment:post_credit',
    'credit:set_limit',
    'user:manage',
  ] as const) {
    assert.equal(roleHasPermission('OPERATOR', denied), false, `should deny ${denied}`);
  }
});

test('the two adjustment permissions are split per PRD §4 and FR-A3', () => {
  // PRD §4 lets collections staff "record manual collections"...
  assert.equal(roleHasPermission('OPERATOR', 'adjustment:record_collection'), true);
  // ...but FR-A3 keeps credit notes, write-offs and corrections restricted.
  assert.equal(roleHasPermission('OPERATOR', 'adjustment:post_credit'), false);
  assert.equal(roleHasPermission('ADMIN', 'adjustment:post_credit'), true);
});

test('the admin-only set is exactly the restricted financial actions', () => {
  assert.deepEqual([...adminOnlyPermissions()].sort(), [
    'adjustment:post_credit',
    'credit:set_limit',
    'customer:write',
    'exception:resolve',
    'payment:allocate',
    'user:manage',
  ]);
});
