/**
 * Authorization guards.
 *
 * These are the ONLY functions that decide whether a caller may proceed. No
 * service, route or action should compare `session.role` itself — ask for the
 * permission instead, so the policy stays in `permissions.ts` and adding a role
 * never means hunting for role checks.
 *
 * Every guard throws (401 or 403) rather than returning a boolean, so a
 * forgotten `if` cannot silently allow an operation. `hasPermission` is the
 * non-throwing variant, for shaping a response rather than gating it.
 */
import { ForbiddenError, unauthenticated } from './errors.ts';
import { roleHasPermission, type Permission, type UserRole } from './permissions.ts';

/**
 * A verified caller. Built by `service.ts` from a signed cookie plus a fresh
 * database read — never from client-supplied data.
 */
export type AuthenticatedSession = {
  readonly userId: string;
  readonly distributorId: string;
  readonly email: string;
  readonly name: string;
  readonly role: UserRole;
  readonly issuedAt: Date;
  readonly expiresAt: Date;
};

/** Asserts the caller is signed in. */
export function requireAuth(session: AuthenticatedSession | null | undefined): AuthenticatedSession {
  if (!session) throw unauthenticated();
  return session;
}

/**
 * Asserts the caller holds one of the given roles.
 *
 * Prefer `requirePermission` — a role check hard-codes policy at the call site,
 * which is what this module exists to avoid. This is here for the rare case
 * where the requirement genuinely is "an administrator", not a capability.
 */
export function requireRole(
  session: AuthenticatedSession | null | undefined,
  ...roles: readonly UserRole[]
): AuthenticatedSession {
  const authenticated = requireAuth(session);
  if (!roles.includes(authenticated.role)) {
    throw new ForbiddenError(
      `This action requires the ${roles.join(' or ')} role.`,
      `role ${authenticated.role} not in [${roles.join(', ')}]`,
    );
  }
  return authenticated;
}

/** Asserts the caller holds every listed permission. */
export function requirePermission(
  session: AuthenticatedSession | null | undefined,
  ...permissions: readonly Permission[]
): AuthenticatedSession {
  const authenticated = requireAuth(session);
  const missing = permissions.filter((p) => !roleHasPermission(authenticated.role, p));
  if (missing.length > 0) {
    throw new ForbiddenError(
      `This action requires: ${missing.join(', ')}.`,
      `role ${authenticated.role} missing [${missing.join(', ')}]`,
    );
  }
  return authenticated;
}

/** Asserts the caller holds at least one of the listed permissions. */
export function requireAnyPermission(
  session: AuthenticatedSession | null | undefined,
  ...permissions: readonly Permission[]
): AuthenticatedSession {
  const authenticated = requireAuth(session);
  if (!permissions.some((p) => roleHasPermission(authenticated.role, p))) {
    throw new ForbiddenError(
      `This action requires one of: ${permissions.join(', ')}.`,
      `role ${authenticated.role} holds none of [${permissions.join(', ')}]`,
    );
  }
  return authenticated;
}

/** Non-throwing check, for deciding what to show rather than what to allow. */
export function hasPermission(
  session: AuthenticatedSession | null | undefined,
  permission: Permission,
): boolean {
  return session ? roleHasPermission(session.role, permission) : false;
}

/**
 * Asserts the caller belongs to the distributor whose data is being touched.
 *
 * Every table is scoped to a distributor, so without this a valid session for
 * one distributor could read another's ledger. Permission checks alone do not
 * cover it: an ADMIN legitimately holds `customer:write` — just not for someone
 * else's customers.
 */
export function requireSameDistributor(
  session: AuthenticatedSession | null | undefined,
  distributorId: string,
): AuthenticatedSession {
  const authenticated = requireAuth(session);
  if (authenticated.distributorId !== distributorId) {
    throw new ForbiddenError(
      'This record belongs to another organisation.',
      `session distributor ${authenticated.distributorId} != target ${distributorId}`,
    );
  }
  return authenticated;
}

/**
 * Binds a permission to an operation, so the requirement is declared once, at
 * the definition, instead of being re-checked (or forgotten) at each call site.
 *
 *   export const createCustomer = protectedOperation(
 *     'customer:write',
 *     async (session, input: CreateCustomerInput) => { ... },
 *   );
 *
 *   await createCustomer(session, input);   // 401/403 enforced before the body runs
 *
 * The handler receives an `AuthenticatedSession`, never a nullable one, so it
 * cannot accidentally run unauthenticated.
 */
export function protectedOperation<Args extends readonly unknown[], Result>(
  permission: Permission | readonly Permission[],
  handler: (session: AuthenticatedSession, ...args: Args) => Result,
): (session: AuthenticatedSession | null | undefined, ...args: Args) => Result {
  const required = Array.isArray(permission) ? permission : [permission as Permission];
  return (session, ...args) => handler(requirePermission(session, ...required), ...args);
}
