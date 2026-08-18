/**
 * HTTP handlers for the auth endpoints.
 *
 * Deliberately framework-agnostic: they take an object with a `Cookie` header
 * and a `json()` method (the Fetch API `Request` satisfies this) and return a
 * plain status/body/headers object. When the Next.js app lands, each route is a
 * three-line adapter:
 *
 *   export async function POST(request: Request) {
 *     const { status, body, headers } = await handleLogin(prisma, request);
 *     return Response.json(body, { status, headers });
 *   }
 *
 * Keeping them here means the auth flow is fully testable now, without a
 * frontend, and the route files stay free of logic.
 */
import type { PrismaClient } from '../generated/prisma/client.ts';
import { toErrorResponse, type ErrorResponseBody } from './errors.ts';
import { login, logout, requireSessionFromRequest, toPublicUser, type PublicUser } from './service.ts';
import { serializeSessionClearCookie } from './session.ts';

/** Minimal request shape. Fetch API `Request` is assignable to this. */
export type JsonRequest = {
  headers: { get(name: string): string | null };
  json(): Promise<unknown>;
};

export type HandlerResponse<T> = {
  status: number;
  body: T;
  headers: Record<string, string>;
};

export type LoginResponseBody =
  | { user: PublicUser; expiresAt: string }
  | ErrorResponseBody
  | { error: { code: 'BAD_REQUEST'; message: string } };

export type SessionResponseBody = { user: PublicUser } | ErrorResponseBody;

function isCredentialPayload(value: unknown): value is { email: string; password: string } {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return typeof candidate.email === 'string' && typeof candidate.password === 'string';
}

/**
 * POST /api/auth/login
 *
 * 200 → `{ user, expiresAt }` plus a `Set-Cookie` session cookie
 * 400 → malformed body
 * 401 → invalid credentials (identical for unknown email, wrong password, and
 *       deactivated account, so this endpoint cannot be used to enumerate users)
 */
export async function handleLogin(
  prisma: PrismaClient,
  request: JsonRequest,
): Promise<HandlerResponse<LoginResponseBody>> {
  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return {
      status: 400,
      body: { error: { code: 'BAD_REQUEST', message: 'Expected a JSON body.' } },
      headers: {},
    };
  }

  if (!isCredentialPayload(payload)) {
    return {
      status: 400,
      body: {
        error: { code: 'BAD_REQUEST', message: 'Both "email" and "password" are required.' },
      },
      headers: {},
    };
  }

  try {
    const result = await login(prisma, payload);
    return {
      status: 200,
      body: { user: result.user, expiresAt: result.expiresAt.toISOString() },
      headers: { 'Set-Cookie': result.setCookie },
    };
  } catch (error) {
    // Never log the submitted password, and never echo the diagnostic message.
    const { status, body } = toErrorResponse(error);
    return { status, body, headers: {} };
  }
}

/**
 * POST /api/auth/logout
 *
 * Always 204 and always clears the cookie, whether or not a valid session was
 * presented — signing out must never fail.
 */
export function handleLogout(): HandlerResponse<null> {
  return { status: 204, body: null, headers: { 'Set-Cookie': logout().setCookie } };
}

/**
 * GET /api/auth/session
 *
 * The endpoint the frontend calls on load to learn who is signed in and what
 * they may do. 200 → `{ user }` (including `permissions`); 401 → not signed in.
 *
 * On 401 the stale cookie is cleared, so a client holding an expired or
 * tampered token is not stuck retrying with it.
 */
export async function handleSession(
  prisma: PrismaClient,
  request: JsonRequest,
): Promise<HandlerResponse<SessionResponseBody>> {
  try {
    const session = await requireSessionFromRequest(prisma, request);
    return { status: 200, body: { user: toPublicUser(session) }, headers: {} };
  } catch (error) {
    const { status, body } = toErrorResponse(error);
    return {
      status,
      body,
      headers: status === 401 ? { 'Set-Cookie': serializeSessionClearCookie() } : {},
    };
  }
}
