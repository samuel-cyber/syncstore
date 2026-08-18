/**
 * Roles and permissions.
 *
 * The model is deliberately the simplest thing that satisfies FR-A2 and FR-A3:
 * two roles, a flat list of permissions, and one static map from role to
 * permissions. There is no per-user override, no permission inheritance and no
 * database table — a role is a column on `users`, and everything else is this
 * file. If a third role is ever needed, it is one entry in `ROLE_PERMISSIONS`.
 *
 * The map below is the ONLY place a role/permission decision is written down.
 * Call sites ask `requirePermission(...)`; they never test the role directly.
 */

/** Mirrors the `user_role` enum in the database (FR-A2). */
export type UserRole = 'ADMIN' | 'OPERATOR';

export const USER_ROLES = ['ADMIN', 'OPERATOR'] as const satisfies readonly UserRole[];

/**
 * Every permission in the system. Named `<resource>:<action>`.
 *
 * Some of these guard operations that are not built yet (allocation, dispute
 * resolution, adjustments). They are listed now so the phases that add those
 * operations wire a guard rather than inventing a new policy — the policy is
 * already decided here.
 */
export const PERMISSIONS = [
  'customer:read',
  'customer:write',
  'transaction:read',
  'transaction:write',
  'payment:read',
  'payment:allocate',
  'exception:read',
  'exception:open',
  'exception:resolve',
  'adjustment:record_collection',
  'adjustment:post_credit',
  'credit:set_limit',
  'report:read',
  'user:manage',
] as const;

export type Permission = (typeof PERMISSIONS)[number];

/**
 * ADMIN has everything, including the sensitive actions FR-A3 requires to be
 * permission-controlled.
 */
const ADMIN_PERMISSIONS: readonly Permission[] = PERMISSIONS;

/**
 * OPERATOR is the "Operator/Collections" role of FR-A2, matching the
 * Sales/Collections Staff persona in PRD §4: "may create transactions, record
 * manual collections, resolve exceptions, and communicate with customers."
 *
 * Grants, and why:
 *   - all reads                     — the role's core job is visibility
 *   - transaction:write             — PRD §4, "may create transactions"
 *   - exception:open                — PRD §4, surfacing a dispute is operational
 *   - adjustment:record_collection  — PRD §4, "record manual collections".
 *                                     This is the one adjustment kind the PRD
 *                                     explicitly grants to collections staff.
 *
 * Withheld, and why:
 *   - customer:write            — creating/editing customers is an ADMIN action
 *   - payment:allocate          — moving money against an obligation
 *   - exception:resolve         — upholding a dispute posts a credit note
 *   - adjustment:post_credit    — credit notes, write-offs, corrections: the
 *                                 "manual ledger adjustments" FR-A3 singles out
 *   - credit:set_limit          — changes credit exposure policy
 *   - user:manage               — account administration
 *
 * Note the split between the two adjustment permissions. Lumping them together
 * would either block the cash collections PRD §4 allows, or hand an operator
 * the write-offs FR-A3 restricts.
 */
const OPERATOR_PERMISSIONS: readonly Permission[] = [
  'customer:read',
  'transaction:read',
  'transaction:write',
  'payment:read',
  'exception:read',
  'exception:open',
  'adjustment:record_collection',
  'report:read',
];

export const ROLE_PERMISSIONS: Readonly<Record<UserRole, readonly Permission[]>> = {
  ADMIN: ADMIN_PERMISSIONS,
  OPERATOR: OPERATOR_PERMISSIONS,
};

const ROLE_PERMISSION_SETS: Readonly<Record<UserRole, ReadonlySet<Permission>>> = {
  ADMIN: new Set(ADMIN_PERMISSIONS),
  OPERATOR: new Set(OPERATOR_PERMISSIONS),
};

export function permissionsForRole(role: UserRole): readonly Permission[] {
  return ROLE_PERMISSIONS[role];
}

export function roleHasPermission(role: UserRole, permission: Permission): boolean {
  return ROLE_PERMISSION_SETS[role].has(permission);
}

/** Permissions ADMIN holds and OPERATOR does not. Used by tests and docs. */
export function adminOnlyPermissions(): readonly Permission[] {
  return PERMISSIONS.filter((p) => !roleHasPermission('OPERATOR', p));
}
