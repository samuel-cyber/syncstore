/**
 * Auth public surface.
 *
 * Import from here rather than reaching into individual files:
 *
 *   import { requireSessionFromRequest, requirePermission } from '../auth/index.ts';
 */
export {
  AuthError,
  ForbiddenError,
  UnauthorizedError,
  invalidCredentials,
  isAuthError,
  toErrorResponse,
  unauthenticated,
  type AuthErrorBody,
  type AuthErrorCode,
  type ErrorResponseBody,
} from './errors.ts';

export {
  handleLogin,
  handleLogout,
  handleSession,
  type HandlerResponse,
  type JsonRequest,
  type LoginResponseBody,
  type SessionResponseBody,
} from './handlers.ts';

export {
  hasPermission,
  protectedOperation,
  requireAnyPermission,
  requireAuth,
  requirePermission,
  requireRole,
  requireSameDistributor,
  type AuthenticatedSession,
} from './guards.ts';

export {
  DUMMY_PASSWORD_HASH,
  hashPassword,
  hashPasswordWithSalt,
  verifyPassword,
} from './password.ts';

export {
  PERMISSIONS,
  ROLE_PERMISSIONS,
  USER_ROLES,
  adminOnlyPermissions,
  permissionsForRole,
  roleHasPermission,
  type Permission,
  type UserRole,
} from './permissions.ts';

export {
  SESSION_COOKIE_NAME,
  SESSION_TTL_SECONDS,
  createSessionToken,
  parseCookieHeader,
  readSessionTokenFromCookieHeader,
  serializeSessionClearCookie,
  serializeSessionCookie,
  verifySessionToken,
  type SessionPayload,
} from './session.ts';

export {
  getSessionFromRequest,
  login,
  logout,
  normalizeEmail,
  requireSessionFromCookieHeader,
  requireSessionFromRequest,
  requireSessionFromToken,
  toPublicUser,
  type HeaderCarrier,
  type LoginResult,
  type PublicUser,
} from './service.ts';
