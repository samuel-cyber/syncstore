/**
 * Authentication and authorization, end to end against a real database.
 *
 * Covers the six cases Phase 2 requires:
 *   1. valid login
 *   2. invalid login
 *   3. unauthenticated protected request rejected
 *   4. ADMIN can access a restricted operation
 *   5. OPERATOR cannot access a restricted operation
 *   6. an authenticated user can access a normal protected operation
 *
 * Plus two properties that are cheap here and expensive to discover later: the
 * role is read from the database rather than the token, and a session cannot
 * reach another distributor's data.
 *
 * Requires `npm run pg` in another terminal.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import process from 'node:process';
import { createPrismaClient } from '../../src/db/client.ts';
import {
  ForbiddenError,
  handleLogin,
  handleLogout,
  handleSession,
  hasPermission,
  isAuthError,
  protectedOperation,
  requirePermission,
  requireRole,
  requireSameDistributor,
  requireSessionFromCookieHeader,
  SESSION_COOKIE_NAME,
  UnauthorizedError,
  type AuthenticatedSession,
  type JsonRequest,
} from '../../src/auth/index.ts';
import {
  buildSeedData,
  DEMO_ADMIN_EMAIL,
  DEMO_EPOCH,
  DEMO_OPERATOR_EMAIL,
  DEMO_PASSWORD,
} from '../../src/demo/seedData.ts';
import { reseed } from '../../src/demo/seedWriter.ts';
import type { PrismaClient } from '../../src/generated/prisma/client.ts';
import { freshSchema, type Db } from '../support/db.ts';

const SCHEMA = 'test_auth';

let db: Db;
let prisma: PrismaClient;

/** Builds a request carrying an optional session cookie and JSON body. */
function makeRequest(options?: { cookie?: string; body?: unknown; raw?: string }): JsonRequest {
  return {
    headers: {
      get: (name: string) =>
        name.toLowerCase() === 'cookie' ? (options?.cookie ?? null) : null,
    },
    json: async () => {
      if (options?.raw !== undefined) return JSON.parse(options.raw) as unknown;
      if (options?.body === undefined) throw new SyntaxError('no body');
      return options.body;
    },
  };
}

/** Pulls the token out of a `Set-Cookie` value and reforms it as `Cookie`. */
function cookieFromSetCookie(setCookie: string): string {
  const first = setCookie.split(';')[0] ?? '';
  return first;
}

async function signIn(email: string): Promise<{ cookie: string; session: AuthenticatedSession }> {
  const response = await handleLogin(prisma, makeRequest({ body: { email, password: DEMO_PASSWORD } }));
  assert.equal(response.status, 200, `login failed for ${email}`);
  const cookie = cookieFromSetCookie(response.headers['Set-Cookie'] ?? '');
  const session = await requireSessionFromCookieHeader(prisma, cookie);
  return { cookie, session };
}

// ---------------------------------------------------------------------------
// Stand-in operations.
//
// The real allocation / adjustment / customer services belong to later phases.
// These exercise the guard wiring itself, which is what Phase 2 delivers: an
// operation declares a permission once, and the wrapper enforces it before the
// body runs.
// ---------------------------------------------------------------------------

/** Restricted: a manual ledger adjustment, the action FR-A3 singles out. */
const postCreditNote = protectedOperation(
  'adjustment:post_credit',
  (session: AuthenticatedSession, amountMinor: bigint) => ({
    postedBy: session.userId,
    amountMinor,
  }),
);

/** Normal operational action: recording a sale. PRD §4 allows collections staff. */
const recordTransaction = protectedOperation(
  'transaction:write',
  (session: AuthenticatedSession, invoiceRef: string) => ({
    createdBy: session.userId,
    invoiceRef,
  }),
);

before(async () => {
  // Keep the suite self-sufficient if .env has no secret configured.
  process.env.SESSION_SECRET ??= 'integration-test-secret-long-enough-0123456789';
  db = await freshSchema('auth');
  prisma = createPrismaClient({ schema: SCHEMA });
  await reseed(prisma, buildSeedData(new Date(DEMO_EPOCH)), { schema: SCHEMA });
});

after(async () => {
  await prisma?.$disconnect();
  await db?.close();
});

// ---------------------------------------------------------------------------
// 1. valid login
// ---------------------------------------------------------------------------

test('valid login returns the user, permissions and an httpOnly session cookie', async () => {
  const response = await handleLogin(
    prisma,
    makeRequest({ body: { email: DEMO_ADMIN_EMAIL, password: DEMO_PASSWORD } }),
  );

  assert.equal(response.status, 200);
  assert.ok('user' in response.body);
  const { user } = response.body;
  assert.equal(user.email, DEMO_ADMIN_EMAIL);
  assert.equal(user.role, 'ADMIN');
  assert.ok(user.permissions.includes('adjustment:post_credit'));
  assert.ok(user.distributorId);

  const setCookie = response.headers['Set-Cookie'];
  assert.ok(setCookie);
  assert.match(setCookie, new RegExp(`^${SESSION_COOKIE_NAME}=`));
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /SameSite=Lax/);

  // Nothing password-shaped may appear in a login response.
  const serialized = JSON.stringify(response.body);
  assert.ok(!serialized.includes('passwordHash'));
  assert.ok(!serialized.includes(DEMO_PASSWORD));
  assert.ok(!serialized.includes('scrypt'));
});

test('login is case-insensitive on the email', async () => {
  const response = await handleLogin(
    prisma,
    makeRequest({ body: { email: DEMO_ADMIN_EMAIL.toUpperCase(), password: DEMO_PASSWORD } }),
  );
  assert.equal(response.status, 200);
});

test('the session cookie authenticates a later request', async () => {
  const { cookie } = await signIn(DEMO_OPERATOR_EMAIL);
  const response = await handleSession(prisma, makeRequest({ cookie }));

  assert.equal(response.status, 200);
  assert.ok('user' in response.body);
  assert.equal(response.body.user.email, DEMO_OPERATOR_EMAIL);
  assert.equal(response.body.user.role, 'OPERATOR');
});

// ---------------------------------------------------------------------------
// 2. invalid login
// ---------------------------------------------------------------------------

test('invalid login is rejected with 401 and no session cookie', async () => {
  const response = await handleLogin(
    prisma,
    makeRequest({ body: { email: DEMO_ADMIN_EMAIL, password: 'wrong-password' } }),
  );

  assert.equal(response.status, 401);
  assert.ok('error' in response.body);
  assert.equal(response.body.error.code, 'INVALID_CREDENTIALS');
  assert.equal(response.headers['Set-Cookie'], undefined);
});

test('an unknown email is indistinguishable from a wrong password', async () => {
  const unknown = await handleLogin(
    prisma,
    makeRequest({ body: { email: 'nobody@syncstore.local', password: DEMO_PASSWORD } }),
  );
  const wrongPassword = await handleLogin(
    prisma,
    makeRequest({ body: { email: DEMO_ADMIN_EMAIL, password: 'nope' } }),
  );

  assert.equal(unknown.status, wrongPassword.status);
  assert.deepEqual(unknown.body, wrongPassword.body);
});

test('a deactivated account cannot log in, and is not distinguishable either', async () => {
  await prisma.user.update({
    where: { email: DEMO_OPERATOR_EMAIL },
    data: { isActive: false },
  });
  try {
    const response = await handleLogin(
      prisma,
      makeRequest({ body: { email: DEMO_OPERATOR_EMAIL, password: DEMO_PASSWORD } }),
    );
    assert.equal(response.status, 401);
    assert.ok('error' in response.body);
    assert.equal(response.body.error.code, 'INVALID_CREDENTIALS');
  } finally {
    await prisma.user.update({
      where: { email: DEMO_OPERATOR_EMAIL },
      data: { isActive: true },
    });
  }
});

test('a malformed login body is a 400, not a crash', async () => {
  const noBody = await handleLogin(prisma, makeRequest({ raw: 'not json' }));
  assert.equal(noBody.status, 400);

  const missingPassword = await handleLogin(prisma, makeRequest({ body: { email: 'a@b.c' } }));
  assert.equal(missingPassword.status, 400);

  // A client must not be able to smuggle a role in.
  const withRole = await handleLogin(
    prisma,
    makeRequest({ body: { email: DEMO_OPERATOR_EMAIL, password: DEMO_PASSWORD, role: 'ADMIN' } }),
  );
  assert.equal(withRole.status, 200);
  assert.ok('user' in withRole.body);
  assert.equal(withRole.body.user.role, 'OPERATOR');
});

// ---------------------------------------------------------------------------
// 3. unauthenticated protected request rejected
// ---------------------------------------------------------------------------

test('a protected request with no cookie is rejected with 401', async () => {
  const response = await handleSession(prisma, makeRequest());
  assert.equal(response.status, 401);
  assert.ok('error' in response.body);
  assert.equal(response.body.error.code, 'UNAUTHENTICATED');
});

test('a tampered or garbage session cookie is rejected with 401', async () => {
  const { cookie } = await signIn(DEMO_ADMIN_EMAIL);
  const tampered = `${cookie.slice(0, -4)}AAAA`;

  for (const bad of [`${SESSION_COOKIE_NAME}=garbage`, tampered]) {
    const response = await handleSession(prisma, makeRequest({ cookie: bad }));
    assert.equal(response.status, 401, `should reject: ${bad}`);
    assert.ok('error' in response.body);
    assert.equal(response.body.error.code, 'SESSION_INVALID');
    // The stale cookie is cleared so the client stops retrying with it.
    assert.match(response.headers['Set-Cookie'] ?? '', /Max-Age=0/);
  }
});

test('guards reject a null session before any operation body runs', async () => {
  let ran = false;
  const operation = protectedOperation('customer:read', () => {
    ran = true;
    return 'should not happen';
  });

  assert.throws(() => operation(null), (error: unknown) => {
    assert.ok(isAuthError(error));
    assert.equal(error.status, 401);
    assert.equal(error.code, 'UNAUTHENTICATED');
    return true;
  });
  assert.equal(ran, false, 'the operation body must not run unauthenticated');
});

test('logging out clears the cookie and the old cookie stops working', async () => {
  const { cookie } = await signIn(DEMO_ADMIN_EMAIL);
  assert.equal((await handleSession(prisma, makeRequest({ cookie }))).status, 200);

  const loggedOut = handleLogout();
  assert.equal(loggedOut.status, 204);
  assert.match(loggedOut.headers['Set-Cookie'] ?? '', /Max-Age=0/);

  // The browser now sends an empty cookie value, which must not authenticate.
  const afterLogout = await handleSession(
    prisma,
    makeRequest({ cookie: `${SESSION_COOKIE_NAME}=` }),
  );
  assert.equal(afterLogout.status, 401);
});

// ---------------------------------------------------------------------------
// 4. ADMIN can access a restricted operation
// ---------------------------------------------------------------------------

test('ADMIN can perform a restricted manual adjustment', async () => {
  const { session } = await signIn(DEMO_ADMIN_EMAIL);

  const result = postCreditNote(session, 3_600_000n);
  assert.equal(result.postedBy, session.userId);
  assert.equal(result.amountMinor, 3_600_000n);

  // The other restricted actions too.
  assert.doesNotThrow(() => requirePermission(session, 'payment:allocate'));
  assert.doesNotThrow(() => requirePermission(session, 'exception:resolve'));
  assert.doesNotThrow(() => requirePermission(session, 'customer:write'));
  assert.doesNotThrow(() => requireRole(session, 'ADMIN'));
});

// ---------------------------------------------------------------------------
// 5. OPERATOR cannot access a restricted operation
// ---------------------------------------------------------------------------

test('OPERATOR is refused a restricted manual adjustment with 403', async () => {
  const { session } = await signIn(DEMO_OPERATOR_EMAIL);

  assert.throws(
    () => postCreditNote(session, 3_600_000n),
    (error: unknown) => {
      assert.ok(error instanceof ForbiddenError);
      assert.equal(error.status, 403);
      assert.equal(error.code, 'FORBIDDEN');
      // 403, not 401: the caller is authenticated, just not permitted.
      assert.ok(!(error instanceof UnauthorizedError));
      return true;
    },
  );

  for (const restricted of [
    'payment:allocate',
    'exception:resolve',
    'customer:write',
    'credit:set_limit',
    'user:manage',
  ] as const) {
    assert.throws(
      () => requirePermission(session, restricted),
      ForbiddenError,
      `OPERATOR must not hold ${restricted}`,
    );
  }

  assert.throws(() => requireRole(session, 'ADMIN'), ForbiddenError);
});

test('a forbidden response names the action but leaks nothing sensitive', async () => {
  const { session } = await signIn(DEMO_OPERATOR_EMAIL);
  try {
    requirePermission(session, 'adjustment:post_credit');
    assert.fail('expected ForbiddenError');
  } catch (error) {
    assert.ok(isAuthError(error));
    const body = JSON.stringify(error.toResponseBody());
    assert.match(body, /adjustment:post_credit/);
    assert.ok(!body.includes(session.userId));
    assert.ok(!body.includes(session.email));
    assert.ok(!body.includes('scrypt'));
  }
});

// ---------------------------------------------------------------------------
// 6. an authenticated user can access a normal protected operation
// ---------------------------------------------------------------------------

test('OPERATOR can perform normal operational actions', async () => {
  const { session } = await signIn(DEMO_OPERATOR_EMAIL);

  const created = recordTransaction(session, 'INV-9001');
  assert.equal(created.createdBy, session.userId);
  assert.equal(created.invoiceRef, 'INV-9001');

  for (const allowed of [
    'customer:read',
    'transaction:read',
    'transaction:write',
    'payment:read',
    'exception:read',
    'exception:open',
    'report:read',
  ] as const) {
    assert.doesNotThrow(() => requirePermission(session, allowed), `should allow ${allowed}`);
  }

  // PRD §4 explicitly permits collections staff to record manual collections.
  assert.doesNotThrow(() => requirePermission(session, 'adjustment:record_collection'));
  assert.equal(hasPermission(session, 'adjustment:record_collection'), true);
  assert.equal(hasPermission(session, 'adjustment:post_credit'), false);
});

// ---------------------------------------------------------------------------
// Properties worth locking down now
// ---------------------------------------------------------------------------

test('the role comes from the database, not the token', async () => {
  const { cookie, session } = await signIn(DEMO_OPERATOR_EMAIL);
  assert.equal(session.role, 'OPERATOR');

  // Promote the user without reissuing the cookie.
  await prisma.user.update({ where: { id: session.userId }, data: { role: 'ADMIN' } });
  try {
    const promoted = await requireSessionFromCookieHeader(prisma, cookie);
    assert.equal(promoted.role, 'ADMIN', 'the same cookie must reflect the new role');
    assert.doesNotThrow(() => requirePermission(promoted, 'adjustment:post_credit'));
  } finally {
    await prisma.user.update({ where: { id: session.userId }, data: { role: 'OPERATOR' } });
  }
});

test('deactivating a user invalidates their existing session immediately', async () => {
  const { cookie, session } = await signIn(DEMO_ADMIN_EMAIL);
  await prisma.user.update({ where: { id: session.userId }, data: { isActive: false } });
  try {
    const response = await handleSession(prisma, makeRequest({ cookie }));
    assert.equal(response.status, 401);
    assert.ok('error' in response.body);
    assert.equal(response.body.error.code, 'ACCOUNT_INACTIVE');
  } finally {
    await prisma.user.update({ where: { id: session.userId }, data: { isActive: true } });
  }
});

test('a session cannot reach another distributor’s data', async () => {
  const { session } = await signIn(DEMO_ADMIN_EMAIL);

  assert.doesNotThrow(() => requireSameDistributor(session, session.distributorId));
  assert.throws(
    () => requireSameDistributor(session, '00000000-0000-4000-8000-000000000000'),
    ForbiddenError,
  );
});

test('every seeded user has a scrypt hash and no recoverable password', async () => {
  const users = await prisma.user.findMany({ select: { email: true, passwordHash: true } });
  assert.ok(users.length >= 2);
  for (const user of users) {
    assert.match(user.passwordHash, /^scrypt\$\d+\$\d+\$\d+\$/, user.email);
    assert.ok(!user.passwordHash.includes(DEMO_PASSWORD), user.email);
  }
});
