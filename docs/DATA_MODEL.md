# SyncStore — Data Model

PostgreSQL 18 · Prisma 7 · integer kobo · append-only ledger

Source of truth: [`prisma/schema.prisma`](../prisma/schema.prisma).
Guarantees Prisma cannot express live in
[`prisma/migrations/20260818090100_ledger_integrity/migration.sql`](../prisma/migrations/20260818090100_ledger_integrity/migration.sql).

Built objects, as verified in the database:

| | |
|---|---|
| Tables | 18 |
| Enum types | 18 |
| Foreign keys | 46 |
| CHECK constraints | 34 |
| Unique constraints | 30 |
| Indexes | 64 |
| Triggers | 10 (9 append-only guards + 1 cross-customer allocation guard) |
| Money columns | 14, all `BIGINT` |

---

## 1. Four rules the schema enforces

**1. Money is integer kobo.** Every monetary column is `BIGINT`, named `*_minor`.
No floats, no `NUMERIC` for amounts. `BIGINT` rather than `INTEGER` because
`INTEGER` caps at ₦21.4m — too small for a distributor's total exposure.
`src/domain/money.ts` holds the only arithmetic, using `bigint` end to end so
nothing is lost converting at the Prisma boundary.

**2. History is append-only.** Nine tables reject `UPDATE` and `DELETE` at the
database level. Corrections are new rows: an allocation is undone by inserting
another allocation that points at it via `reverses_allocation_id`, never by
editing or deleting the original.

**3. Projections are derived, never authoritative.** Columns marked
[PROJECTION] below are a fold of the `ledger_events` stream, kept for read
speed and rebuildable from zero.

**4. `updated_at` marks mutability.** A table with `updated_at` is mutable; one
without it is append-only and trigger-protected. The two sets are disjoint:

| Append-only (9) | Mutable (9) |
|---|---|
| `ledger_events` | `distributors` |
| `payment_events` | `users` |
| `allocations` | `customers` |
| `adjustments` | `customer_channels` |
| `exception_notes` | `credit_accounts` |
| `exception_evidence` | `transactions` |
| `behaviour_snapshots` | `transaction_line_items` |
| `message_events` | `payments` |
| `audit_events` | `exceptions` |

---

## 2. Entities and relationships

```
distributors ──1:N── users
     │
     └──1:N── customers ──1:1── credit_accounts
                  │
                  ├──1:N── customer_channels      (PHONE / WHATSAPP / BANK_PAYER_REF)
                  │
                  ├──1:N── transactions ──1:N── transaction_line_items
                  │             │
                  │             └──1:N── allocations ──N:1── payments
                  │                                            │
                  ├──1:N── payment_events ──1:0..1─────────────┘
                  │          (idempotency boundary)   origin event
                  │
                  ├──1:N── adjustments
                  ├──1:N── exceptions ──1:N── exception_notes
                  │                    └──1:N── exception_evidence
                  ├──1:N── behaviour_snapshots
                  ├──1:N── message_events
                  └──1:N── ledger_events   ← APPEND-ONLY SOURCE OF TRUTH

audit_events  (actor → any entity, by entity_type + entity_id)
```

Maps onto PRD §7 as follows. The two additions beyond §7 both earn their place:
`payment_events` is what makes idempotency possible for all four adapter event
kinds, and `customer_channels` is what payment matching resolves a payer
reference against.

| PRD §7 concept | Table(s) |
|---|---|
| Distributor | `distributors`, `users` |
| Retailer/Contractor | `customers`, `customer_channels` |
| CreditAccount | `credit_accounts` |
| Transaction | `transactions`, `transaction_line_items` |
| Payment | `payments` (+ `payment_events`, the raw envelope) |
| Allocation | `allocations` |
| Exception | `exceptions`, `exception_notes`, `exception_evidence`, `adjustments` |
| BehaviourSnapshot | `behaviour_snapshots` |
| MessageEvent | `message_events` |
| AuditEvent | `audit_events` |
| *(ledger substrate)* | `ledger_events` |

### Relationship notes

- **`payments` ↔ `payment_events` is a deliberate split.** One event *created*
  the payment (`payments.payment_event_id`, unique — one event can never yield
  two payments). Later events *refer to* it
  (`payment_events.referenced_payment_id`) for reversals and failures, which
  have no payment of their own to create. Without the split, a
  `PAYMENT_REVERSED` event would have nowhere to record its idempotency key.
- **`allocations` is a many-to-many join carrying an amount.** One payment can
  settle several invoices; one invoice can be settled by several payments. This
  is what makes partial payment a first-class case rather than an error.
- **`payments.customer_id` is nullable.** An unattributable payment is stored
  with no customer and reviewed by a human. Nullability *is* the review queue.
- **`ledger_events.customer_id` is nullable** for the same reason: a payment can
  arrive before anyone knows whose it is.
- **`adjustments.exception_id`** links a credit note back to the dispute that
  justified it, so an upheld claim leaves an auditable chain.

---

## 3. Enums

18 enum types, all mapped to snake_case Postgres types.

| Enum | Values |
|---|---|
`user_role` | ADMIN, OPERATOR
`customer_status` | ACTIVE, INACTIVE
`channel_kind` | PHONE, WHATSAPP, BANK_PAYER_REF
`credit_account_state` | ACTIVE, ON_HOLD, CLOSED
`transaction_status` | OPEN, PARTIALLY_PAID, SETTLED, CANCELLED
`payment_event_kind` | PAYMENT_RECEIVED, PAYMENT_PENDING, PAYMENT_REVERSED, PAYMENT_FAILED
`payment_event_outcome` | ACCEPTED, DUPLICATE, REJECTED
`payment_match_status` | PENDING, UNMATCHED, SUGGESTED, PARTIALLY_ALLOCATED, MATCHED, REVERSED, FAILED
`adjustment_kind` | CREDIT_NOTE, WRITE_OFF, CASH_COLLECTION, CORRECTION
`adjustment_direction` | CREDIT, DEBIT
`exception_type` | SHORT_DELIVERY, DAMAGED_GOODS, WRONG_QUANTITY, AMBIGUOUS_PAYMENT, OTHER
`exception_status` | OPEN, UNDER_REVIEW, RESOLVED_UPHELD, RESOLVED_REJECTED, WITHDRAWN
`ledger_event_type` | TRANSACTION_CREATED, TRANSACTION_CANCELLED, PAYMENT_RECEIVED, PAYMENT_ALLOCATED, PAYMENT_UNALLOCATED, PAYMENT_REVERSED, PAYMENT_FAILED, ADJUSTMENT_POSTED, EXCEPTION_OPENED, EXCEPTION_RESOLVED, CREDIT_LIMIT_CHANGED
`behaviour_snapshot_status` | SCORED, INSUFFICIENT_HISTORY
`trust_band` | HIGH_RISK, WATCH, GOOD, STRONG
`message_direction` | OUTBOUND, INBOUND
`message_template` | PAYMENT_CONFIRMATION, PARTIAL_PAYMENT_CONFIRMATION, BALANCE_SUMMARY, STATEMENT_RESPONSE, DISPUTE_ACKNOWLEDGEMENT
`message_status` | QUEUED, SENT, DELIVERED, FAILED

### Why `DISPUTED` is not a `transaction_status`

FR-C3 lists Open, Partially Paid, Settled, Disputed, Cancelled. A transaction
can be *partially paid **and** disputed at the same time*, so storing both in
one column destroys information. `transaction_status` therefore holds only the
payment-derived state, and the display status FR-C3 asks for is computed:

```
displayStatus = hasOpenException ? 'DISPUTED' : status
```

The payment state survives a dispute being opened and closed.

---

## 4. Important constraints

### Payment idempotency (FR-D6)

Three independent guards, so no payment can be counted twice:

| Constraint | Guards against |
|---|---|
`payment_events_idempotency_key_key` UNIQUE | the same logical event being ingested twice (a retried webhook) |
`payment_events_provider_provider_event_id_key` UNIQUE `(provider, provider_event_id)` | a provider redelivering an event under a fresh idempotency key |
`payments_payment_event_id_key` UNIQUE | one event producing two payment rows |
`ledger_events_dedupe_key_key` UNIQUE | a double-submitted allocation or adjustment posting twice |
`payment_events_idempotency_key_not_blank` CHECK | an empty key defeating the unique index |

Ingestion is INSERT-first: a duplicate key raises a unique violation and the
service returns the original outcome, appending nothing.

### Balance integrity

| Constraint | Effect |
|---|---|
`transactions_settled_within_amount` | `paid + credited <= amount` — **over-settlement is structurally impossible** |
`payments_allocated_within_amount` | a payment cannot be allocated beyond its own value |
`payments_allocated_requires_customer` | `allocated > 0` requires a customer, so unmatched funds cannot be quietly applied |
`allocations_amount_positive` | allocations are always positive; reversal is a new row, not a negative amount |
`allocations_cannot_reverse_self` | a reversal cannot point at itself |
`line_items_total_is_product` | `line_total = quantity × unit_price` |
`credit_accounts_*_non_negative` | limits, exposure and unapplied credit stay ≥ 0 |
`transactions_due_after_issue` | an invoice cannot fall due before it is issued |
`ledger_events_amount_non_negative` | event amounts are unsigned; direction is carried by `type`, never by sign |

An overpayment does not violate these — the remainder belongs in
`credit_accounts.unapplied_credit_minor`, which exists precisely so surplus
funds are never silently absorbed.

### Workflow integrity

| Constraint | Effect |
|---|---|
`exceptions_terminal_status_is_resolved` | a terminal status requires `resolved_at`, a live one forbids it |
`exceptions_has_subject` | an exception must be about a transaction or a payment |
`snapshots_score_matches_status` | a score and band exist **iff** status is `SCORED` — "scored but unexplained" is unrepresentable (FR-G2) |
`snapshots_score_in_range` | 0 ≤ score ≤ 100 |
`payments_confidence_is_probability` | match confidence stays within [0, 1] |

### Triggers

`syncstore_reject_history_mutation()` — attached to all nine historical tables;
raises on any row-level `UPDATE` or `DELETE`.

`syncstore_assert_allocation_customer_match()` — `BEFORE INSERT` on
`allocations`; rejects allocating a payment to another customer's obligation, or
allocating a payment that has no customer. This spans three tables so it cannot
be a CHECK, and it is the one mistake that would corrupt two relationships at
once, so it is enforced in the database rather than trusted to the engine.

> **TRUNCATE is the one deliberate escape hatch.** PostgreSQL does not fire
> row-level triggers for `TRUNCATE`, which is how `db:reset` and the seed wipe
> the database for a clean demo run. No application code path reaches it; every
> ordinary `UPDATE`/`DELETE` fails loudly, including one typed by hand into a
> SQL console.

### Indexes

Beyond primary and unique keys, indexes target the actual read paths:

| Index | Serves |
|---|---|
`payments (distributor_id, match_status)` | the payment review queue (FR-D4) |
`payments (payer_ref)` | matching an incoming payer reference |
`customer_channels (kind, value)` | reverse lookup payer ref → customer |
`transactions (distributor_id, due_date)` | overdue/ageing reports and FIFO allocation order |
`transactions (customer_id, status)` | customer detail screen |
`ledger_events (distributor_id, seq)` | the polling high-water mark (`MAX(seq)`) |
`ledger_events (customer_id, seq)` | customer statement (FR-H4) |
`behaviour_snapshots (customer_id, computed_at)` | latest score per customer |
`message_events (customer_id, created_at)` | the WhatsApp thread |
`audit_events (entity_type, entity_id)` | audit trail for one record |

`ledger_events.seq` is `BIGSERIAL` and doubles as the primary key, so the
polling endpoint costs one indexed read.

---

## 5. Commands

The bundled local database is PGlite — real PostgreSQL 18 compiled to
WebAssembly, exposed over a TCP socket. No Docker, no system Postgres, nothing
to start on stage. Point `DATABASE_URL` at a real server and nothing else
changes.

```bash
cp .env.example .env

npm run pg          # terminal 1: start local PostgreSQL (Ctrl+C to stop)
npm run db:setup    # terminal 2: migrate + generate client + seed
```

| Command | Does |
|---|---|
`npm run pg` | start the bundled PostgreSQL (persists to `.data/pg`) |
`npm run pg:fresh` | same, wiping the data directory first |
`npm run db:deploy` | apply pending migrations (no shadow database needed) |
`npm run db:generate` | regenerate the Prisma client into `src/generated/prisma` |
`npm run db:seed` | truncate and write the deterministic demo dataset |
`npm run db:setup` | deploy + generate + seed |
`npm run db:validate` | validate `schema.prisma` |
`npm run db:status` | show which migrations are applied |
`npm run db:diff` | preview SQL for schema changes not yet in a migration |
`npm run db:migrate` | create and apply a new migration (needs `SHADOW_DATABASE_URL`) |
`npm run db:reset` | drop, re-migrate and re-seed |
`npm run db:studio` | open Prisma Studio |
`npm run check` | structural guards + validate + typecheck + tests |

### Adding a migration

```bash
# 1. edit prisma/schema.prisma
npm run db:diff        # 2. review the SQL that would be generated
npm run db:migrate     # 3. create + apply it
```

Hand-written SQL (triggers, CHECK constraints, functions) goes in its own
migration directory, as `20260818090100_ledger_integrity` does. Prisma leaves
these alone: `prisma migrate diff --from-migrations` reports **no drift**, so
they are not dropped on subsequent migrations.

---

## 6. Seed data

`src/demo/seedData.ts` builds the dataset as a **pure function of `now`**;
`src/demo/seedWriter.ts` writes it. Ids come from `SHA-256(stable key)`, so
they are identical on every run and readable in a console
(`idFor('txn:grace:inv-1006')`). Nothing calls `Date.now()` or `Math.random()`.

Seeding twice produces a byte-identical database — asserted in
`tests/integration/seed-determinism.test.ts` by hashing every row, reseeding,
and hashing again. That is what makes PRD §21's "repeat the demo from a clean
state" true.

```bash
npm run db:seed                                              # pinned epoch, reproducible
SEED_NOW="$(date -u +%Y-%m-%dT%H:%M:%S.000Z)" npm run db:seed  # history relative to now
```

Use `SEED_NOW` before a live demo so the trailing-7-day windows the anomaly
detector reads line up with the actual day.

### What is seeded, and why

Distributor **Adeyemi Wholesale** (building materials — the PRD's own worked
example), two users, and three customers each exercising a different path:

| Customer | History | Exists to demonstrate |
|---|---|---|
Grace Retail & Trading | 6 invoices, 5 settled on time, ₦600,000 cement invoice part-paid ₦300,000, 12-bag short-delivery dispute under review | the PRD's ledger example, partial payment, live dispute |
Chidi Building Supplies | 5 invoices, two settled late, ₦1.34m exposure, no payment for 30 days, one rejected damage claim, one cash collection | the anomaly alert: payments stopped while exposure rose |
Northgate Contractors Ltd | 2 invoices, 22 days of history | FR-G2 refusing a Trust Score on thin history |

Plus one ₦150,000 payment from "BLESSING STORES ENT" that matches nobody, so
the unmatched review queue has content on first load.

Resulting exposure: Grace ₦300,000 · Chidi ₦1,340,000 · Northgate ₦420,000 ·
**total ₦2,060,000**. Grace's ₦300,000 reproduces the PRD's example ledger
exactly.

**Documented assumptions** (PRD §10 requires these to be explicit):

- All figures are synthetic. Internally consistent, but not real trading data.
- Credentials are `admin@syncstore.local` / `operator@syncstore.local`, password
  `demo1234`, hashed with scrypt using a **fixed salt derived per email** so
  rows are identical across runs. Real accounts get a random salt. Development
  and demo only — see `docs/AUTH.md`.
- Only **one** `behaviour_snapshots` row is seeded, for Northgate, with status
  `INSUFFICIENT_HISTORY` and no score. The Trust Score formula is a later phase;
  seeding invented scores would put fabricated numbers in the database that the
  real scorer would contradict. This row needs no formula — it is the FR-G2
  gate declining to produce one.
- Message bodies are literal seed text, not rendered templates. The template
  renderer and gateway are a later phase.
- `payments.match_confidence` values (0.950 for invoice-reference matches,
  0.000 for the unmatched payment) are illustrative of what the matching engine
  will produce. The engine itself is not built.

---

## 7. Known limitation of the bundled database

`@electric-sql/pglite-socket` multiplexes every TCP connection onto a single
PGlite instance, and **session state is shared between connections**. Two
connections that each `SET search_path` will clobber one another and silently
query the wrong schema.

Handled in two places, both no-ops against a real PostgreSQL server:

- `tests/support/db.ts` pins the schema in the same round trip as each
  statement rather than relying on session state.
- `npm test` runs test files with `--test-concurrency=1`.

Also note `PG_MAX_CONNECTIONS` in `.env`: pglite-socket defaults to **one**
connection, which is too low for Prisma's pool plus the test suite.

---

## 8. Not modelled yet

Deferred to the phases that need them, so the schema does not carry speculative
columns:

| Table | Phase |
|---|---|
`risk_alerts` | anomaly detection |
`reconciliation_decisions` (rules fired + confidence per decision) | reconciliation engine |
`demo_runs` | demo simulation |

`payments.match_status` and `payments.match_confidence` already carry enough for
the review queue; the per-decision audit trail arrives with the engine.
