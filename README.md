# SyncStore

A shared trade-credit operating layer for independent wholesalers/distributors
and the small businesses they supply. It reconciles payments, maintains a shared
transaction record, handles partial payments and disputes, and turns repeated
trade activity into behavioural signals for credit decisions.

Hackaholics 7.0 — Digital Transformation.

> **Status: database foundation + authentication.** The schema, migrations,
> deterministic seed, money/clock primitives and session auth with role-based
> authorization are built and tested. The payment engine, Trust Score, anomaly
> detection, messaging and frontend are not — see [Roadmap](#roadmap).

## Requirements

Node 22.18 or newer. Nothing else — no Docker, no PostgreSQL install.

The local database is [PGlite](https://pglite.dev): real PostgreSQL 18 compiled
to WebAssembly, exposed over a TCP socket, so Prisma Migrate and Prisma Client
talk to it exactly as they would to a managed server. Point `DATABASE_URL` at a
real PostgreSQL server and nothing in the codebase changes.

## Quickstart

```bash
npm install
cp .env.example .env

# terminal 1 — local PostgreSQL (Ctrl+C to stop)
npm run pg

# terminal 2 — migrate, generate the client, seed the demo data
npm run db:setup

# verify everything
npm run check
```

Seeded logins: `admin@syncstore.local` (ADMIN) and `operator@syncstore.local`
(OPERATOR), password `demo1234`. Development and demo only — see
[docs/AUTH.md](docs/AUTH.md).

## Project layout

```
prisma/
  schema.prisma              the PostgreSQL schema
  migrations/
    ..._init/                tables, enums, indexes, foreign keys
    ..._ledger_integrity/    CHECK constraints + append-only triggers (hand-written)
  seed.ts                    seed CLI

src/
  auth/                      scrypt passwords, signed session cookies, guards
    password.ts              hash / verify (the only hashing implementation)
    session.ts               HMAC-signed token + cookie serialisation
    permissions.ts           the single role -> permission map
    guards.ts                requireAuth / requireRole / requirePermission
    service.ts               login, logout, cookie -> verified session
    handlers.ts              login / session / logout HTTP handlers
  domain/                    PURE. no database, no clock, no randomness
    money.ts                 integer kobo arithmetic
    clock.ts                 the only seam through which time enters
  db/client.ts               Prisma client + driver adapter
  demo/
    seedData.ts              the demo dataset, a pure function of `now`
    seedWriter.ts            writes it, in foreign-key order, in one transaction
  generated/prisma/          generated client (gitignored)

tests/
  unit/                      no database; milliseconds
  integration/               real PostgreSQL
  support/db.ts              isolated schema per test file

scripts/
  pg.ts                      the bundled local PostgreSQL
  check-structure.sh         determinism / layering / money guards
```

## Design rules

These are enforced mechanically, not by convention.

**Money is integer kobo.** Every monetary column is `BIGINT` named `*_minor`,
and `src/domain/money.ts` uses `bigint` end to end. No floats touch an amount.

**History is append-only.** Nine tables reject `UPDATE` and `DELETE` via
database triggers. Corrections are new rows — an allocation is undone by
inserting one that points at it, never by editing the original.

**Time is injected.** `Date.now()`, `new Date()` and `Math.random()` are banned
inside `src/domain/` and `npm run check:structure` fails the build if one
appears. Without this the Trust Score and anomaly threshold could not be
reproduced in a test or on stage twice in a row.

**The domain is independent of everything else.** `src/domain/` may not import
the database, services, adapters, the app or generated code. The same script
enforces it. This is what makes the business logic testable without a UI.

Full detail: [docs/DATA_MODEL.md](docs/DATA_MODEL.md) ·
architecture: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) ·
PRD: [docs/PRD_extracted.txt](docs/PRD_extracted.txt)

## Commands

| Command | Does |
|---|---|
`npm run pg` | start the bundled PostgreSQL (persists to `.data/pg`) |
`npm run pg:fresh` | same, wiping the data directory first |
`npm run db:setup` | deploy migrations + generate client + seed |
`npm run db:deploy` | apply pending migrations |
`npm run db:migrate` | create and apply a new migration |
`npm run db:diff` | preview SQL for schema changes not yet in a migration |
`npm run db:seed` | truncate and write the deterministic demo dataset |
`npm run db:reset` | drop, re-migrate, re-seed |
`npm run db:studio` | browse the data |
`npm test` | all tests |
`npm run test:unit` | unit tests only (no database needed) |
`npm run lint` | static-analysis guards (determinism, layering, auth secrets) |
`npm run build` | `prisma generate` + `tsc --noEmit` |
`npm run typecheck` | `tsc --noEmit` |
`npm run check` | structural guards + schema validate + typecheck + tests |

## Testing

`node --test` with no test framework and no build step — Node runs the
TypeScript directly.

- **`tests/unit/`** — pure. Money arithmetic, and the internal consistency of
  the demo dataset (projections agree with their facts, nothing is
  over-settled, no allocation crosses customers). No database.
- **`tests/integration/`** — real PostgreSQL, one isolated schema per file.
  Proves the guarantees the schema language cannot express: historical rows
  cannot be edited or deleted, the same payment cannot be ingested twice, an
  obligation cannot be over-settled, a payment cannot be allocated across
  customers, and seeding twice yields a byte-identical database.

Integration tests need `npm run pg` running. `npm run test:unit` never does.

## What is real, simulated and synthetic

Stated plainly because PRD §21 requires the team to be able to answer it.

| | |
|---|---|
| **Real** | The PostgreSQL schema, its constraints and triggers; the ledger design; money arithmetic; authentication and authorization; every test. |
| **Simulated by design** | Payments (an internal adapter, never a bank API) and WhatsApp messaging. Neither is a fallback — no live provider is contacted at any point. |
| **Synthetic** | All seeded figures. Internally consistent, not real trading data. |
| **Not built yet** | Payment/reconciliation engine, Trust Score, anomaly detection, messaging templates, frontend. |

No Wema API and no WhatsApp Business API is used, called, or depended on.

## Roadmap

Built:

- [x] Schema, migrations, append-only ledger, idempotency constraints
- [x] Deterministic seed data
- [x] Money and clock primitives; structural guards
- [x] Authentication (scrypt + signed session cookie) and role-based
      authorization — see [docs/AUTH.md](docs/AUTH.md)

Next, in order:

- [ ] Ledger core: event types, state machines, projection fold + rebuild
- [ ] Customer and transaction management (behind the existing guards)
- [ ] Payment adapter, idempotent ingestion, reconciliation, review queue
- [ ] Exceptions, adjustments, statements
- [ ] Simulated WhatsApp templates + polling updates
- [ ] Trust Score (six-factor weighted formula, PRD §9)
- [ ] Anomaly alerts (statistical velocity threshold)
- [ ] Deterministic demo mode

Explicitly out of scope: WebSocket/SSE push, external exports, additional
payment rails, any trained model.
