-- =============================================================================
--  SyncStore — ledger integrity
--
--  Prisma's schema language cannot express CHECK constraints, triggers, or
--  functions, so the guarantees that make the ledger trustworthy live here.
--  This migration is hand-written and must be kept in step with
--  prisma/schema.prisma by hand.
--
--  Two classes of guarantee:
--
--    1. VALUE CONSTRAINTS  — money is positive, projections can never exceed
--       the obligation they summarise, statuses agree with their nullable
--       companions. Over-allocation becomes structurally impossible rather
--       than merely unlikely.
--
--    2. APPEND-ONLY HISTORY — UPDATE and DELETE are rejected outright on
--       every historical table. Corrections must be new rows.
--
--  NOTE ON TRUNCATE: PostgreSQL does not fire row-level triggers for
--  TRUNCATE. That is deliberate and is the single administrative escape
--  hatch used by `npm run db:reset` to wipe the database for a clean demo
--  run. No application code path can reach it. Every ordinary
--  UPDATE/DELETE — including one issued by a buggy service or by hand in a
--  SQL console — fails loudly.
-- =============================================================================


-- -----------------------------------------------------------------------------
-- 1. VALUE CONSTRAINTS
-- -----------------------------------------------------------------------------

-- Obligations -----------------------------------------------------------------
ALTER TABLE "transactions"
  ADD CONSTRAINT "transactions_amount_positive"
    CHECK ("amount_minor" > 0),
  ADD CONSTRAINT "transactions_paid_non_negative"
    CHECK ("amount_paid_minor" >= 0),
  ADD CONSTRAINT "transactions_credited_non_negative"
    CHECK ("amount_credited_minor" >= 0),
  -- The core over-allocation guard: settled value can never exceed the
  -- obligation. A reconciliation bug that tried to over-apply a payment would
  -- abort the transaction instead of corrupting the balance.
  ADD CONSTRAINT "transactions_settled_within_amount"
    CHECK ("amount_paid_minor" + "amount_credited_minor" <= "amount_minor"),
  ADD CONSTRAINT "transactions_terms_non_negative"
    CHECK ("terms_days" >= 0),
  ADD CONSTRAINT "transactions_due_after_issue"
    CHECK ("due_date" >= "issued_at");

ALTER TABLE "transaction_line_items"
  ADD CONSTRAINT "line_items_quantity_positive"
    CHECK ("quantity" > 0),
  ADD CONSTRAINT "line_items_unit_price_non_negative"
    CHECK ("unit_price_minor" >= 0),
  -- Line totals must actually be the product they claim to be.
  ADD CONSTRAINT "line_items_total_is_product"
    CHECK ("line_total_minor" = "quantity"::BIGINT * "unit_price_minor");

-- Credit relationship ---------------------------------------------------------
ALTER TABLE "credit_accounts"
  ADD CONSTRAINT "credit_accounts_limit_non_negative"
    CHECK ("credit_limit_minor" >= 0),
  ADD CONSTRAINT "credit_accounts_exposure_non_negative"
    CHECK ("exposure_minor" >= 0),
  ADD CONSTRAINT "credit_accounts_unapplied_non_negative"
    CHECK ("unapplied_credit_minor" >= 0),
  ADD CONSTRAINT "credit_accounts_terms_non_negative"
    CHECK ("terms_days" >= 0);

-- Payments --------------------------------------------------------------------
ALTER TABLE "payments"
  ADD CONSTRAINT "payments_amount_positive"
    CHECK ("amount_minor" > 0),
  ADD CONSTRAINT "payments_allocated_non_negative"
    CHECK ("allocated_minor" >= 0),
  ADD CONSTRAINT "payments_allocated_within_amount"
    CHECK ("allocated_minor" <= "amount_minor"),
  ADD CONSTRAINT "payments_confidence_is_probability"
    CHECK ("match_confidence" IS NULL
           OR ("match_confidence" >= 0 AND "match_confidence" <= 1)),
  -- A payment that has not been matched to a customer cannot have been
  -- allocated to any of that customer's obligations. This enforces the PRD
  -- rule that unmatched funds are never silently assigned.
  ADD CONSTRAINT "payments_allocated_requires_customer"
    CHECK ("allocated_minor" = 0 OR "customer_id" IS NOT NULL);

ALTER TABLE "payment_events"
  ADD CONSTRAINT "payment_events_idempotency_key_not_blank"
    CHECK (length(btrim("idempotency_key")) > 0),
  ADD CONSTRAINT "payment_events_provider_not_blank"
    CHECK (length(btrim("provider")) > 0),
  ADD CONSTRAINT "payment_events_provider_event_id_not_blank"
    CHECK (length(btrim("provider_event_id")) > 0);

-- Allocations are always positive; a reversal is a new row pointing at the
-- row it cancels, never a negative amount and never an edit.
ALTER TABLE "allocations"
  ADD CONSTRAINT "allocations_amount_positive"
    CHECK ("amount_minor" > 0),
  ADD CONSTRAINT "allocations_cannot_reverse_self"
    CHECK ("reverses_allocation_id" IS NULL OR "reverses_allocation_id" <> "id");

ALTER TABLE "adjustments"
  ADD CONSTRAINT "adjustments_amount_positive"
    CHECK ("amount_minor" > 0),
  ADD CONSTRAINT "adjustments_reason_not_blank"
    CHECK (length(btrim("reason")) > 0);

-- Exceptions ------------------------------------------------------------------
ALTER TABLE "exceptions"
  ADD CONSTRAINT "exceptions_claimed_amount_positive"
    CHECK ("claimed_amount_minor" IS NULL OR "claimed_amount_minor" > 0),
  ADD CONSTRAINT "exceptions_resolved_after_opened"
    CHECK ("resolved_at" IS NULL OR "resolved_at" >= "opened_at"),
  -- A terminal status must carry a resolution timestamp, and a non-terminal
  -- one must not. Keeps "is this dispute closed?" answerable from one column.
  ADD CONSTRAINT "exceptions_terminal_status_is_resolved"
    CHECK (
      ("status" IN ('RESOLVED_UPHELD', 'RESOLVED_REJECTED', 'WITHDRAWN')
        AND "resolved_at" IS NOT NULL)
      OR
      ("status" IN ('OPEN', 'UNDER_REVIEW') AND "resolved_at" IS NULL)
    ),
  -- An exception must be about something.
  ADD CONSTRAINT "exceptions_has_subject"
    CHECK ("transaction_id" IS NOT NULL OR "payment_id" IS NOT NULL);

-- Ledger ----------------------------------------------------------------------
ALTER TABLE "ledger_events"
  -- Event amounts are unsigned; direction is carried by `type`, never by sign.
  ADD CONSTRAINT "ledger_events_amount_non_negative"
    CHECK ("amount_minor" IS NULL OR "amount_minor" >= 0),
  ADD CONSTRAINT "ledger_events_recorded_not_before_occurred"
    CHECK ("recorded_at" >= "occurred_at" - INTERVAL '1 day');

-- Behavioural intelligence ----------------------------------------------------
ALTER TABLE "behaviour_snapshots"
  ADD CONSTRAINT "snapshots_score_in_range"
    CHECK ("score" IS NULL OR ("score" >= 0 AND "score" <= 100)),
  ADD CONSTRAINT "snapshots_counts_non_negative"
    CHECK ("transaction_count" >= 0 AND "tenure_days" >= 0),
  -- FR-G2: a score and a band exist if and only if the customer cleared the
  -- minimum-history gate. This makes "scored but unexplained" unrepresentable.
  ADD CONSTRAINT "snapshots_score_matches_status"
    CHECK (
      ("status" = 'SCORED' AND "score" IS NOT NULL AND "band" IS NOT NULL)
      OR
      ("status" = 'INSUFFICIENT_HISTORY' AND "score" IS NULL AND "band" IS NULL)
    );


-- -----------------------------------------------------------------------------
-- 2. APPEND-ONLY HISTORY
-- -----------------------------------------------------------------------------

-- Rejects any row-level UPDATE or DELETE on a historical table.
CREATE OR REPLACE FUNCTION "syncstore_reject_history_mutation"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION
    'syncstore: % on "%" is forbidden — % is append-only. Record a new corrective event instead of modifying history.',
    TG_OP, TG_TABLE_NAME, TG_TABLE_NAME
    USING ERRCODE = 'restrict_violation';
END;
$$;

COMMENT ON FUNCTION "syncstore_reject_history_mutation"() IS
  'Guards append-only ledger tables. Fires BEFORE UPDATE/DELETE per row. Does not fire on TRUNCATE, which is the deliberate administrative reset path.';

-- Attach the guard to every historical table.
DO $$
DECLARE
  t text;
  protected_tables text[] := ARRAY[
    'ledger_events',        -- the source of truth
    'payment_events',       -- the idempotency boundary
    'allocations',          -- reversal = new row
    'adjustments',          -- corrections are new rows
    'exception_notes',      -- discussion trail
    'exception_evidence',   -- evidence references
    'behaviour_snapshots',  -- score history must stay diffable
    'message_events',       -- what the customer was actually told
    'audit_events'          -- who did what
  ];
BEGIN
  FOREACH t IN ARRAY protected_tables LOOP
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I '
      'FOR EACH ROW EXECUTE FUNCTION "syncstore_reject_history_mutation"()',
      t || '_append_only', t
    );
  END LOOP;
END;
$$;


-- -----------------------------------------------------------------------------
-- 3. CROSS-ROW LEDGER INVARIANT
-- -----------------------------------------------------------------------------

-- A payment may only be allocated to an obligation belonging to the same
-- customer. This cannot be expressed as a CHECK because it spans three tables,
-- but it is the one mistake that would silently corrupt two relationships at
-- once, so it is enforced in the database rather than trusted to the engine.
CREATE OR REPLACE FUNCTION "syncstore_assert_allocation_customer_match"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  payment_customer uuid;
  txn_customer     uuid;
BEGIN
  SELECT "customer_id" INTO payment_customer
    FROM "payments" WHERE "id" = NEW."payment_id";
  SELECT "customer_id" INTO txn_customer
    FROM "transactions" WHERE "id" = NEW."transaction_id";

  IF payment_customer IS NULL THEN
    RAISE EXCEPTION
      'syncstore: cannot allocate payment % — it is not matched to a customer yet.',
      NEW."payment_id"
      USING ERRCODE = 'restrict_violation';
  END IF;

  IF payment_customer <> txn_customer THEN
    RAISE EXCEPTION
      'syncstore: cross-customer allocation rejected — payment % belongs to customer %, transaction % belongs to customer %.',
      NEW."payment_id", payment_customer, NEW."transaction_id", txn_customer
      USING ERRCODE = 'restrict_violation';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "allocations_customer_match"
  BEFORE INSERT ON "allocations"
  FOR EACH ROW EXECUTE FUNCTION "syncstore_assert_allocation_customer_match"();
