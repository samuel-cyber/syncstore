/**
 * Auth service — login, logout, and turning a cookie into a verified caller.
 *
 * This is the only module that touches both the database and the session
 * primitives. Routes and server actions should use `requireSessionFromRequest`
 * and then the guards; nothing else needs to know how a session is encoded.
 */
import type { PrismaClient } from '../generated/prisma/client.ts';
import { invalidCredentials, UnauthorizedError } from './errors.ts';
import type { AuthenticatedSession } from './guards.ts';
import { DUMMY_PASSWORD_HASH, verifyPassword } from './password.ts';
import { permissionsForRole, type Permission, type UserRole } from './permissions.ts';
import {
  createSessionToken,
  readSessionTokenFromCookieHeader,
  serializeSessionClearCookie,
  serializeSessionCookie,
  verifySessionToken,
} from './session.ts';

/** Anything with a `Cookie` header. Structural, so Fetch `Request` fits. */
export type HeaderCarrier = { headers: { get(name: string): string | null } };

/** The user shape that is safe to send to a client. Never includes a hash. */
export type PublicUser = {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  distributorId: string;
  permissions: readonly Permission[];
};

export type LoginResult = {
  session: AuthenticatedSession;
  user: PublicUser;
  /** Raw token. Only for non-browser clients; browsers get the cookie. */
  token: string;
  /** Ready-made `Set-Cookie` value. */
  setCookie: string;
  expiresAt: Date;
};

export function toPublicUser(session: AuthenticatedSession): PublicUser {
  return {
    id: session.userId,
    email: session.email,
    name: session.name,
    role: session.role,
    distributorId: session.distributorId,
    permissions: permissionsForRole(session.role),
  };
}

/** Emails are stored and compared lowercased, so login is case-insensitive. */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/**
 * Signs a user in.
 *
 * Throws `UnauthorizedError(INVALID_CREDENTIALS)` for an unknown email, a wrong
 * password, or a deactivated account — deliberately indistinguishable, so an
 * unauthenticated caller cannot use this endpoint to discover which emails are
 * registered or which accounts are disabled. The unknown-email branch still
 * runs a full scrypt verification against a dummy hash so the timing matches
 * too.
 */
export async function login(
  prisma: PrismaClient,
  credentials: { email: string; password: string },
  options?: { now?: Date; ttlSeconds?: number; secure?: boolean },
): Promise<LoginResult> {
  const email = normalizeEmail(credentials.email ?? '');
  const password = credentials.password ?? '';

  // Reject empty input without a database round trip, but keep the same error.
  if (email.length === 0 || password.length === 0) {
    throw invalidCredentials('empty email or password');
  }

  const user = await prisma.user.findUnique({
    where: { email },
    select: {
      id: true,
      distributorId: true,
      email: true,
      name: true,
      role: true,
      isActive: true,
      passwordHash: true,
    },
  });

  if (!user) {
    verifyPassword(password, DUMMY_PASSWORD_HASH); // equalise timing
    throw invalidCredentials(`no user for email`);
  }

  const passwordMatches = verifyPassword(password, user.passwordHash);
  if (!passwordMatches) throw invalidCredentials('password mismatch');

  // Checked after the password so a disabled account is not distinguishable
  // from a wrong password by timing or by response.
  if (!user.isActive) throw invalidCredentials('account inactive');

  const { token, issuedAt, expiresAt } = createSessionToken(user.id, {
    now: options?.now,
    ttlSeconds: options?.ttlSeconds,
  });

  const session: AuthenticatedSession = {
    userId: user.id,
    distributorId: user.distributorId,
    email: user.email,
    name: user.name,
    role: user.role,
    issuedAt,
    expiresAt,
  };

  return {
    session,
    user: toPublicUser(session),
    token,
    setCookie: serializeSessionCookie(token, {
      maxAgeSeconds: Math.max(0, Math.floor((expiresAt.getTime() - issuedAt.getTime()) / 1000)),
      secure: options?.secure,
    }),
    expiresAt,
  };
}

/** The `Set-Cookie` value that ends a session. Stateless: nothing to delete. */
export function logout(options?: { secure?: boolean }): { setCookie: string } {
  return { setCookie: serializeSessionClearCookie({ secure: options?.secure }) };
}

/**
 * Resolves a token into a verified caller, or throws a precise 401.
 *
 * The role, name and active flag come from this database read — never from the
 * token — so a demotion or deactivation applies on the next request.
 */
export async function requireSessionFromToken(
  prisma: PrismaClient,
  token: string | undefined | null,
  options?: { now?: Date },
): Promise<AuthenticatedSession> {
  const verified = verifySessionToken(token, { now: options?.now });
  if (!verified.ok) {
    if (verified.reason === 'expired') {
      throw new UnauthorizedError(
        'SESSION_EXPIRED',
        'Your session has expired. Please sign in again.',
        'token expired',
      );
    }
    throw new UnauthorizedError(
      token ? 'SESSION_INVALID' : 'UNAUTHENTICATED',
      token ? 'Your session is no longer valid. Please sign in again.' : 'Authentication required.',
      `token ${verified.reason}`,
    );
  }

  const user = await prisma.user.findUnique({
    where: { id: verified.payload.sub },
    select: {
      id: true,
      distributorId: true,
      email: true,
      name: true,
      role: true,
      isActive: true,
    },
  });

  if (!user) {
    throw new UnauthorizedError(
      'SESSION_INVALID',
      'Your session is no longer valid. Please sign in again.',
      'session subject no longer exists',
    );
  }

  if (!user.isActive) {
    throw new UnauthorizedError(
      'ACCOUNT_INACTIVE',
      'This account has been deactivated.',
      'user is inactive',
    );
  }

  return {
    userId: user.id,
    distributorId: user.distributorId,
    email: user.email,
    name: user.name,
    role: user.role,
    issuedAt: new Date(verified.payload.iat * 1000),
    expiresAt: new Date(verified.payload.exp * 1000),
  };
}

/** Same as above, reading the token from a `Cookie` header. Throws 401. */
export async function requireSessionFromCookieHeader(
  prisma: PrismaClient,
  cookieHeader: string | undefined | null,
  options?: { now?: Date },
): Promise<AuthenticatedSession> {
  return requireSessionFromToken(prisma, readSessionTokenFromCookieHeader(cookieHeader), options);
}

/**
 * The entry point for API routes and server actions.
 *
 *   const session = await requireSessionFromRequest(prisma, request);
 *   requirePermission(session, 'payment:allocate');
 */
export async function requireSessionFromRequest(
  prisma: PrismaClient,
  request: HeaderCarrier,
  options?: { now?: Date },
): Promise<AuthenticatedSession> {
  return requireSessionFromCookieHeader(prisma, request.headers.get('cookie'), options);
}

/**
 * Nullable variant, for endpoints that behave differently when signed out
 * rather than refusing. Swallows the 401 on purpose.
 */
export async function getSessionFromRequest(
  prisma: PrismaClient,
  request: HeaderCarrier,
  options?: { now?: Date },
): Promise<AuthenticatedSession | null> {
  try {
    return await requireSessionFromRequest(prisma, request, options);
  } catch {
    return null;
  }
}
