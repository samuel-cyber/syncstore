# Authentication & Authorization

Phase 2. Zero new runtime dependencies — `node:crypto` only, per
`docs/ARCHITECTURE.md` §A.3.

## Login method

Email + password, exchanged for an **HMAC-signed httpOnly session cookie**.

- Passwords are hashed with **scrypt** (`N=16384, r=8, p=1`, 64-byte key, random
  16-byte salt). Stored as `scrypt$N$r$p$salt$hash` — self-describing, so cost
  parameters can be raised later without invalidating existing hashes.
- Verification is constant-time (`timingSafeEqual`). An unknown email still runs
  a full scrypt verification against a dummy hash, so timing does not reveal
  which emails are registered.
- Session cookie `syncstore_session`, `HttpOnly`, `SameSite=Lax`, `Path=/`,
  `Secure` in production, 12-hour TTL.
- **The token contains only a user id and timestamps — no role.** The role,
  name and `is_active` flag are read from the database on every request, so a
  client-supplied role is structurally impossible, and a demotion or
  deactivation takes effect on the very next request.
- Sessions are stateless (no session table, no migration). Revoking a single
  session before expiry is therefore not possible; deactivating the user
  (`users.is_active = false`) is the revocation path and is enforced per request.

`SESSION_SECRET` (≥32 chars) must be set. Rotating it invalidates all sessions.

## Roles

| | ADMIN | OPERATOR |
|---|---|---|
View customers / transactions / payments / exceptions / reports | ✅ | ✅ |
Create transactions | ✅ | ✅ |
Open an exception | ✅ | ✅ |
Record a cash collection | ✅ | ✅ |
Create / edit customers | ✅ | ❌ |
Allocate payments | ✅ | ❌ |
Resolve disputes | ✅ | ❌ |
Post credit notes / write-offs / corrections | ✅ | ❌ |
Change credit limits | ✅ | ❌ |
Manage users | ✅ | ❌ |

OPERATOR is the "Operator/Collections" role of FR-A2, matching PRD §4's
Sales/Collections Staff: *"may create transactions, record manual collections,
resolve exceptions, and communicate with customers."*

Two judgement calls worth knowing:

1. **The two adjustment permissions are split.** PRD §4 explicitly lets
   collections staff *record manual collections*, while FR-A3 restricts *manual
   ledger adjustments*. So `adjustment:record_collection` is granted to
   OPERATOR and `adjustment:post_credit` (credit notes, write-offs,
   corrections) is ADMIN-only. Lumping them together would either block
   sanctioned cash collections or hand out write-offs.
2. **`exception:resolve` is ADMIN-only**, even though PRD §4 lists resolving
   exceptions under collections staff — upholding a dispute posts a credit note,
   which FR-A3 restricts. Your brief also placed "resolve disputes" under ADMIN.
   If you want operators to resolve *rejections* only, that is a split like (1).

Changing any of this is one edit to `ROLE_PERMISSIONS` in
`src/auth/permissions.ts`. That map is the only place policy is written down.

## Protected operations

Guards live in `src/auth/guards.ts` and are the only place authorization is
decided. Never compare `session.role` at a call site.

```ts
requireAuth(session)                              // 401 if not signed in
requireRole(session, 'ADMIN')                     // 403 if wrong role
requirePermission(session, 'payment:allocate')    // 403 if missing (preferred)
requireAnyPermission(session, 'a', 'b')           // 403 if none held
requireSameDistributor(session, distributorId)    // 403 across tenants
hasPermission(session, 'customer:write')          // boolean, for shaping output
```

Preferred pattern — declare the requirement once, at the definition:

```ts
export const allocatePayment = protectedOperation(
  'payment:allocate',
  async (session, input: AllocateInput) => { /* session is non-nullable here */ },
);

await allocatePayment(session, input);   // 401/403 enforced before the body runs
```

In a route or server action:

```ts
import { requireSessionFromRequest, requirePermission, toErrorResponse } from '../auth/index.ts';

export async function POST(request: Request) {
  try {
    const session = await requireSessionFromRequest(prisma, request);
    requirePermission(session, 'transaction:write');
    // ...
  } catch (error) {
    const { status, body } = toErrorResponse(error);   // never leaks internals
    return Response.json(body, { status });
  }
}
```

The full permission list is `PERMISSIONS` in `src/auth/permissions.ts`. Several
guard operations that later phases will add (allocation, dispute resolution,
adjustments); the policy is already decided, so those phases wire a guard rather
than inventing one.

## Development credentials

Seeded by `npm run db:seed`. **Development and demo only** — never seed these
into a real deployment.

| Role | Email | Password |
|---|---|---|
ADMIN | `admin@syncstore.local` | `demo1234` |
OPERATOR | `operator@syncstore.local` | `demo1234` |

Seeded hashes use a **fixed salt derived per email**, purely so reseeding
produces byte-identical rows for the determinism test. Real accounts get a
random salt from `hashPassword`.

## How the frontend authenticates

Three endpoints, implemented as transport-agnostic handlers in
`src/auth/handlers.ts`. Each Next.js route is a three-line adapter:

```ts
export async function POST(request: Request) {
  const { status, body, headers } = await handleLogin(prisma, request);
  return Response.json(body, { status, headers });
}
```

| Endpoint | Handler | Returns |
|---|---|---|
`POST /api/auth/login` | `handleLogin` | `200 { user, expiresAt }` + `Set-Cookie` · `400` malformed body · `401` bad credentials |
`GET /api/auth/session` | `handleSession` | `200 { user }` · `401` (and clears the stale cookie) |
`POST /api/auth/logout` | `handleLogout` | `204` + cookie-clearing `Set-Cookie` |

Client rules:

1. **Always send `credentials: 'include'`** (or `same-origin`). The cookie is
   `HttpOnly` — JavaScript cannot read or attach it manually.
2. **Call `GET /api/auth/session` on load** to learn who is signed in. A `401`
   means show the login screen.
3. **Use `user.permissions` to shape the UI** — hide the "Post credit note"
   button when `adjustment:post_credit` is absent. This is presentation only;
   the server enforces it regardless.
4. **On any `401`, redirect to login.** Distinguish by `error.code`:
   `UNAUTHENTICATED`, `SESSION_EXPIRED`, `SESSION_INVALID`, `ACCOUNT_INACTIVE`,
   `INVALID_CREDENTIALS`. On any `403` (`code: 'FORBIDDEN'`) show a
   not-permitted message — do not redirect.
5. **Never send a role.** It is ignored; the server reads it from the database.

`user` shape:

```ts
{ id, email, name, role: 'ADMIN' | 'OPERATOR', distributorId, permissions: string[] }
```

Error shape, for every failure:

```ts
{ error: { code: string, message: string } }   // message is safe to display
```

## Known gaps

- **No login rate limiting or account lockout.** A brute-force attempt is only
  slowed by scrypt's cost. Worth adding before any real deployment.
- **No password reset, change-password, or user-management endpoints.** Users
  exist only via the seed.
- **No CSRF token.** `SameSite=Lax` covers the cases that matter for a
  same-origin dashboard; a cross-origin frontend would need one.
- **Sessions cannot be individually revoked** (see above).
