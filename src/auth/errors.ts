/**
 * Auth errors.
 *
 * Two shapes only, mapping to the two HTTP statuses the brief requires:
 *
 *   401 UnauthorizedError — not signed in, or the session is invalid/expired
 *   403 ForbiddenError    — signed in, but not allowed to do this
 *
 * Every error carries a `publicMessage` that is safe to return to a client, and
 * a stable `code` the frontend can branch on. Anything diagnostic stays in the
 * (server-side) `message`. `toResponseBody()` is the only thing that should
 * ever be serialized to a caller.
 */

export type AuthErrorCode =
  | 'UNAUTHENTICATED'
  | 'INVALID_CREDENTIALS'
  | 'SESSION_EXPIRED'
  | 'SESSION_INVALID'
  | 'ACCOUNT_INACTIVE'
  | 'FORBIDDEN';

export type AuthErrorBody = {
  error: { code: AuthErrorCode; message: string };
};

/** Response body for any handled failure, including non-auth ones. */
export type ErrorResponseBody = {
  error: { code: AuthErrorCode | 'INTERNAL'; message: string };
};

export class AuthError extends Error {
  readonly status: number;
  readonly code: AuthErrorCode;
  readonly publicMessage: string;

  constructor(options: {
    status: number;
    code: AuthErrorCode;
    publicMessage: string;
    message?: string;
  }) {
    super(options.message ?? options.publicMessage);
    this.name = 'AuthError';
    this.status = options.status;
    this.code = options.code;
    this.publicMessage = options.publicMessage;
  }

  /** The only representation that should reach a client. */
  toResponseBody(): AuthErrorBody {
    return { error: { code: this.code, message: this.publicMessage } };
  }
}

export class UnauthorizedError extends AuthError {
  constructor(code: Extract<
    AuthErrorCode,
    'UNAUTHENTICATED' | 'INVALID_CREDENTIALS' | 'SESSION_EXPIRED' | 'SESSION_INVALID' | 'ACCOUNT_INACTIVE'
  >, publicMessage: string, message?: string) {
    super({ status: 401, code, publicMessage, message });
    this.name = 'UnauthorizedError';
  }
}

export class ForbiddenError extends AuthError {
  constructor(publicMessage = 'You do not have permission to perform this action.', message?: string) {
    super({ status: 403, code: 'FORBIDDEN', publicMessage, message });
    this.name = 'ForbiddenError';
  }
}

/**
 * Invalid credentials.
 *
 * The public message is identical whether the email is unknown or the password
 * is wrong — telling them apart would let an attacker enumerate registered
 * accounts. `password.ts` keeps the *timing* identical for the same reason.
 */
export function invalidCredentials(diagnostic?: string): UnauthorizedError {
  return new UnauthorizedError(
    'INVALID_CREDENTIALS',
    'Invalid email or password.',
    diagnostic ?? 'invalid credentials',
  );
}

export function unauthenticated(diagnostic?: string): UnauthorizedError {
  return new UnauthorizedError(
    'UNAUTHENTICATED',
    'Authentication required.',
    diagnostic ?? 'no valid session',
  );
}

export function isAuthError(error: unknown): error is AuthError {
  return error instanceof AuthError;
}

/**
 * Maps any thrown value to an HTTP status and a safe response body.
 *
 * Use this in every route's catch block. Non-auth errors collapse to a bare 500
 * so an internal message, stack, SQL fragment or hash can never reach a client.
 * Log the original server-side; return only what this produces.
 */
export function toErrorResponse(error: unknown): { status: number; body: ErrorResponseBody } {
  if (isAuthError(error)) {
    return { status: error.status, body: error.toResponseBody() };
  }
  return {
    status: 500,
    body: { error: { code: 'INTERNAL', message: 'Something went wrong.' } },
  };
}
