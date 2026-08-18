-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "user_role" AS ENUM ('ADMIN', 'OPERATOR');

-- CreateEnum
CREATE TYPE "customer_status" AS ENUM ('ACTIVE', 'INACTIVE');

-- CreateEnum
CREATE TYPE "channel_kind" AS ENUM ('PHONE', 'WHATSAPP', 'BANK_PAYER_REF');

-- CreateEnum
CREATE TYPE "credit_account_state" AS ENUM ('ACTIVE', 'ON_HOLD', 'CLOSED');

-- CreateEnum
CREATE TYPE "transaction_status" AS ENUM ('OPEN', 'PARTIALLY_PAID', 'SETTLED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "payment_event_kind" AS ENUM ('PAYMENT_RECEIVED', 'PAYMENT_PENDING', 'PAYMENT_REVERSED', 'PAYMENT_FAILED');

-- CreateEnum
CREATE TYPE "payment_event_outcome" AS ENUM ('ACCEPTED', 'DUPLICATE', 'REJECTED');

-- CreateEnum
CREATE TYPE "payment_match_status" AS ENUM ('PENDING', 'UNMATCHED', 'SUGGESTED', 'PARTIALLY_ALLOCATED', 'MATCHED', 'REVERSED', 'FAILED');

-- CreateEnum
CREATE TYPE "adjustment_kind" AS ENUM ('CREDIT_NOTE', 'WRITE_OFF', 'CASH_COLLECTION', 'CORRECTION');

-- CreateEnum
CREATE TYPE "adjustment_direction" AS ENUM ('CREDIT', 'DEBIT');

-- CreateEnum
CREATE TYPE "exception_type" AS ENUM ('SHORT_DELIVERY', 'DAMAGED_GOODS', 'WRONG_QUANTITY', 'AMBIGUOUS_PAYMENT', 'OTHER');

-- CreateEnum
CREATE TYPE "exception_status" AS ENUM ('OPEN', 'UNDER_REVIEW', 'RESOLVED_UPHELD', 'RESOLVED_REJECTED', 'WITHDRAWN');

-- CreateEnum
CREATE TYPE "ledger_event_type" AS ENUM ('TRANSACTION_CREATED', 'TRANSACTION_CANCELLED', 'PAYMENT_RECEIVED', 'PAYMENT_ALLOCATED', 'PAYMENT_UNALLOCATED', 'PAYMENT_REVERSED', 'PAYMENT_FAILED', 'ADJUSTMENT_POSTED', 'EXCEPTION_OPENED', 'EXCEPTION_RESOLVED', 'CREDIT_LIMIT_CHANGED');

-- CreateEnum
CREATE TYPE "behaviour_snapshot_status" AS ENUM ('SCORED', 'INSUFFICIENT_HISTORY');

-- CreateEnum
CREATE TYPE "trust_band" AS ENUM ('HIGH_RISK', 'WATCH', 'GOOD', 'STRONG');

-- CreateEnum
CREATE TYPE "message_direction" AS ENUM ('OUTBOUND', 'INBOUND');

-- CreateEnum
CREATE TYPE "message_template" AS ENUM ('PAYMENT_CONFIRMATION', 'PARTIAL_PAYMENT_CONFIRMATION', 'BALANCE_SUMMARY', 'STATEMENT_RESPONSE', 'DISPUTE_ACKNOWLEDGEMENT');

-- CreateEnum
CREATE TYPE "message_status" AS ENUM ('QUEUED', 'SENT', 'DELIVERED', 'FAILED');

-- CreateTable
CREATE TABLE "distributors" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "currency" CHAR(3) NOT NULL DEFAULT 'NGN',
    "timezone" TEXT NOT NULL DEFAULT 'Africa/Lagos',
    "business_category" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "distributors_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL,
    "distributor_id" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "password_hash" TEXT NOT NULL,
    "role" "user_role" NOT NULL DEFAULT 'OPERATOR',
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customers" (
    "id" UUID NOT NULL,
    "distributor_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "external_ref" TEXT,
    "business_type" TEXT,
    "address" TEXT,
    "status" "customer_status" NOT NULL DEFAULT 'ACTIVE',
    "created_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "customers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_channels" (
    "id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "kind" "channel_kind" NOT NULL,
    "value" TEXT NOT NULL,
    "is_primary" BOOLEAN NOT NULL DEFAULT false,
    "verified" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "customer_channels_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "credit_accounts" (
    "id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "credit_limit_minor" BIGINT NOT NULL DEFAULT 0,
    "exposure_minor" BIGINT NOT NULL DEFAULT 0,
    "unapplied_credit_minor" BIGINT NOT NULL DEFAULT 0,
    "terms_days" INTEGER NOT NULL DEFAULT 14,
    "state" "credit_account_state" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "credit_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "transactions" (
    "id" UUID NOT NULL,
    "distributor_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "invoice_ref" TEXT,
    "description" TEXT,
    "amount_minor" BIGINT NOT NULL,
    "amount_paid_minor" BIGINT NOT NULL DEFAULT 0,
    "amount_credited_minor" BIGINT NOT NULL DEFAULT 0,
    "status" "transaction_status" NOT NULL DEFAULT 'OPEN',
    "terms_days" INTEGER NOT NULL,
    "issued_at" TIMESTAMPTZ(3) NOT NULL,
    "due_date" TIMESTAMPTZ(3) NOT NULL,
    "source_ref" TEXT,
    "created_by_user_id" UUID,
    "cancelled_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "transactions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "transaction_line_items" (
    "id" UUID NOT NULL,
    "transaction_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "description" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "unit_price_minor" BIGINT NOT NULL,
    "line_total_minor" BIGINT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "transaction_line_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_events" (
    "id" UUID NOT NULL,
    "distributor_id" UUID NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "provider_event_id" TEXT NOT NULL,
    "kind" "payment_event_kind" NOT NULL,
    "outcome" "payment_event_outcome" NOT NULL,
    "payload_raw" JSONB NOT NULL,
    "referenced_payment_id" UUID,
    "occurred_at" TIMESTAMPTZ(3) NOT NULL,
    "received_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payment_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payments" (
    "id" UUID NOT NULL,
    "distributor_id" UUID NOT NULL,
    "customer_id" UUID,
    "payment_event_id" UUID NOT NULL,
    "amount_minor" BIGINT NOT NULL,
    "allocated_minor" BIGINT NOT NULL DEFAULT 0,
    "currency" CHAR(3) NOT NULL DEFAULT 'NGN',
    "payer_ref" TEXT,
    "narration" TEXT,
    "external_ref" TEXT,
    "match_status" "payment_match_status" NOT NULL DEFAULT 'UNMATCHED',
    "match_confidence" DECIMAL(4,3),
    "occurred_at" TIMESTAMPTZ(3) NOT NULL,
    "reversed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "payments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "allocations" (
    "id" UUID NOT NULL,
    "payment_id" UUID NOT NULL,
    "transaction_id" UUID NOT NULL,
    "amount_minor" BIGINT NOT NULL,
    "created_by_user_id" UUID,
    "reverses_allocation_id" UUID,
    "reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "allocations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "adjustments" (
    "id" UUID NOT NULL,
    "distributor_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "transaction_id" UUID,
    "exception_id" UUID,
    "kind" "adjustment_kind" NOT NULL,
    "direction" "adjustment_direction" NOT NULL,
    "amount_minor" BIGINT NOT NULL,
    "reason" TEXT NOT NULL,
    "created_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "adjustments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "exceptions" (
    "id" UUID NOT NULL,
    "distributor_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "transaction_id" UUID,
    "payment_id" UUID,
    "type" "exception_type" NOT NULL,
    "status" "exception_status" NOT NULL DEFAULT 'OPEN',
    "claimed_amount_minor" BIGINT,
    "reason" TEXT NOT NULL,
    "resolution_note" TEXT,
    "opened_by_user_id" UUID,
    "resolved_by_user_id" UUID,
    "opened_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolved_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "exceptions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "exception_notes" (
    "id" UUID NOT NULL,
    "exception_id" UUID NOT NULL,
    "author_user_id" UUID,
    "body" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "exception_notes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "exception_evidence" (
    "id" UUID NOT NULL,
    "exception_id" UUID NOT NULL,
    "label" TEXT NOT NULL,
    "ref" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "exception_evidence_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ledger_events" (
    "seq" BIGSERIAL NOT NULL,
    "distributor_id" UUID NOT NULL,
    "customer_id" UUID,
    "transaction_id" UUID,
    "payment_id" UUID,
    "exception_id" UUID,
    "type" "ledger_event_type" NOT NULL,
    "amount_minor" BIGINT,
    "payload" JSONB NOT NULL,
    "actor_user_id" UUID,
    "dedupe_key" TEXT,
    "occurred_at" TIMESTAMPTZ(3) NOT NULL,
    "recorded_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ledger_events_pkey" PRIMARY KEY ("seq")
);

-- CreateTable
CREATE TABLE "behaviour_snapshots" (
    "id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "computed_at" TIMESTAMPTZ(3) NOT NULL,
    "status" "behaviour_snapshot_status" NOT NULL,
    "score" INTEGER,
    "band" "trust_band",
    "factors" JSONB NOT NULL,
    "facts" JSONB NOT NULL,
    "transaction_count" INTEGER NOT NULL,
    "tenure_days" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "behaviour_snapshots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "message_events" (
    "id" UUID NOT NULL,
    "distributor_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "direction" "message_direction" NOT NULL,
    "template" "message_template",
    "channel" "channel_kind" NOT NULL DEFAULT 'WHATSAPP',
    "address" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "status" "message_status" NOT NULL DEFAULT 'SENT',
    "transaction_id" UUID,
    "payment_id" UUID,
    "exception_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "message_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_events" (
    "id" UUID NOT NULL,
    "distributor_id" UUID NOT NULL,
    "actor_user_id" UUID,
    "action" TEXT NOT NULL,
    "entity_type" TEXT NOT NULL,
    "entity_id" TEXT NOT NULL,
    "before" JSONB,
    "after" JSONB,
    "request_id" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "distributors_slug_key" ON "distributors"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE INDEX "users_distributor_id_role_idx" ON "users"("distributor_id", "role");

-- CreateIndex
CREATE INDEX "customers_distributor_id_status_idx" ON "customers"("distributor_id", "status");

-- CreateIndex
CREATE INDEX "customers_distributor_id_name_idx" ON "customers"("distributor_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "customers_distributor_id_external_ref_key" ON "customers"("distributor_id", "external_ref");

-- CreateIndex
CREATE INDEX "customer_channels_kind_value_idx" ON "customer_channels"("kind", "value");

-- CreateIndex
CREATE UNIQUE INDEX "customer_channels_customer_id_kind_value_key" ON "customer_channels"("customer_id", "kind", "value");

-- CreateIndex
CREATE UNIQUE INDEX "credit_accounts_customer_id_key" ON "credit_accounts"("customer_id");

-- CreateIndex
CREATE INDEX "transactions_customer_id_status_idx" ON "transactions"("customer_id", "status");

-- CreateIndex
CREATE INDEX "transactions_distributor_id_status_idx" ON "transactions"("distributor_id", "status");

-- CreateIndex
CREATE INDEX "transactions_distributor_id_due_date_idx" ON "transactions"("distributor_id", "due_date");

-- CreateIndex
CREATE INDEX "transactions_customer_id_issued_at_idx" ON "transactions"("customer_id", "issued_at");

-- CreateIndex
CREATE UNIQUE INDEX "transactions_distributor_id_invoice_ref_key" ON "transactions"("distributor_id", "invoice_ref");

-- CreateIndex
CREATE UNIQUE INDEX "transaction_line_items_transaction_id_position_key" ON "transaction_line_items"("transaction_id", "position");

-- CreateIndex
CREATE UNIQUE INDEX "payment_events_idempotency_key_key" ON "payment_events"("idempotency_key");

-- CreateIndex
CREATE INDEX "payment_events_distributor_id_received_at_idx" ON "payment_events"("distributor_id", "received_at");

-- CreateIndex
CREATE INDEX "payment_events_kind_outcome_idx" ON "payment_events"("kind", "outcome");

-- CreateIndex
CREATE UNIQUE INDEX "payment_events_provider_provider_event_id_key" ON "payment_events"("provider", "provider_event_id");

-- CreateIndex
CREATE UNIQUE INDEX "payments_payment_event_id_key" ON "payments"("payment_event_id");

-- CreateIndex
CREATE INDEX "payments_distributor_id_match_status_idx" ON "payments"("distributor_id", "match_status");

-- CreateIndex
CREATE INDEX "payments_customer_id_occurred_at_idx" ON "payments"("customer_id", "occurred_at");

-- CreateIndex
CREATE INDEX "payments_payer_ref_idx" ON "payments"("payer_ref");

-- CreateIndex
CREATE UNIQUE INDEX "allocations_reverses_allocation_id_key" ON "allocations"("reverses_allocation_id");

-- CreateIndex
CREATE INDEX "allocations_payment_id_idx" ON "allocations"("payment_id");

-- CreateIndex
CREATE INDEX "allocations_transaction_id_idx" ON "allocations"("transaction_id");

-- CreateIndex
CREATE INDEX "adjustments_customer_id_created_at_idx" ON "adjustments"("customer_id", "created_at");

-- CreateIndex
CREATE INDEX "adjustments_transaction_id_idx" ON "adjustments"("transaction_id");

-- CreateIndex
CREATE INDEX "exceptions_customer_id_status_idx" ON "exceptions"("customer_id", "status");

-- CreateIndex
CREATE INDEX "exceptions_distributor_id_status_idx" ON "exceptions"("distributor_id", "status");

-- CreateIndex
CREATE INDEX "exceptions_transaction_id_idx" ON "exceptions"("transaction_id");

-- CreateIndex
CREATE INDEX "exception_notes_exception_id_created_at_idx" ON "exception_notes"("exception_id", "created_at");

-- CreateIndex
CREATE INDEX "exception_evidence_exception_id_idx" ON "exception_evidence"("exception_id");

-- CreateIndex
CREATE UNIQUE INDEX "ledger_events_dedupe_key_key" ON "ledger_events"("dedupe_key");

-- CreateIndex
CREATE INDEX "ledger_events_distributor_id_seq_idx" ON "ledger_events"("distributor_id", "seq");

-- CreateIndex
CREATE INDEX "ledger_events_customer_id_seq_idx" ON "ledger_events"("customer_id", "seq");

-- CreateIndex
CREATE INDEX "ledger_events_transaction_id_seq_idx" ON "ledger_events"("transaction_id", "seq");

-- CreateIndex
CREATE INDEX "ledger_events_payment_id_idx" ON "ledger_events"("payment_id");

-- CreateIndex
CREATE INDEX "ledger_events_type_occurred_at_idx" ON "ledger_events"("type", "occurred_at");

-- CreateIndex
CREATE INDEX "behaviour_snapshots_customer_id_computed_at_idx" ON "behaviour_snapshots"("customer_id", "computed_at");

-- CreateIndex
CREATE INDEX "behaviour_snapshots_status_score_idx" ON "behaviour_snapshots"("status", "score");

-- CreateIndex
CREATE INDEX "message_events_customer_id_created_at_idx" ON "message_events"("customer_id", "created_at");

-- CreateIndex
CREATE INDEX "message_events_distributor_id_created_at_idx" ON "message_events"("distributor_id", "created_at");

-- CreateIndex
CREATE INDEX "audit_events_entity_type_entity_id_idx" ON "audit_events"("entity_type", "entity_id");

-- CreateIndex
CREATE INDEX "audit_events_actor_user_id_created_at_idx" ON "audit_events"("actor_user_id", "created_at");

-- CreateIndex
CREATE INDEX "audit_events_distributor_id_created_at_idx" ON "audit_events"("distributor_id", "created_at");

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_distributor_id_fkey" FOREIGN KEY ("distributor_id") REFERENCES "distributors"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customers" ADD CONSTRAINT "customers_distributor_id_fkey" FOREIGN KEY ("distributor_id") REFERENCES "distributors"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customers" ADD CONSTRAINT "customers_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_channels" ADD CONSTRAINT "customer_channels_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "credit_accounts" ADD CONSTRAINT "credit_accounts_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_distributor_id_fkey" FOREIGN KEY ("distributor_id") REFERENCES "distributors"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transaction_line_items" ADD CONSTRAINT "transaction_line_items_transaction_id_fkey" FOREIGN KEY ("transaction_id") REFERENCES "transactions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_events" ADD CONSTRAINT "payment_events_distributor_id_fkey" FOREIGN KEY ("distributor_id") REFERENCES "distributors"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_events" ADD CONSTRAINT "payment_events_referenced_payment_id_fkey" FOREIGN KEY ("referenced_payment_id") REFERENCES "payments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_distributor_id_fkey" FOREIGN KEY ("distributor_id") REFERENCES "distributors"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_payment_event_id_fkey" FOREIGN KEY ("payment_event_id") REFERENCES "payment_events"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "allocations" ADD CONSTRAINT "allocations_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "allocations" ADD CONSTRAINT "allocations_transaction_id_fkey" FOREIGN KEY ("transaction_id") REFERENCES "transactions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "allocations" ADD CONSTRAINT "allocations_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "allocations" ADD CONSTRAINT "allocations_reverses_allocation_id_fkey" FOREIGN KEY ("reverses_allocation_id") REFERENCES "allocations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "adjustments" ADD CONSTRAINT "adjustments_distributor_id_fkey" FOREIGN KEY ("distributor_id") REFERENCES "distributors"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "adjustments" ADD CONSTRAINT "adjustments_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "adjustments" ADD CONSTRAINT "adjustments_transaction_id_fkey" FOREIGN KEY ("transaction_id") REFERENCES "transactions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "adjustments" ADD CONSTRAINT "adjustments_exception_id_fkey" FOREIGN KEY ("exception_id") REFERENCES "exceptions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "adjustments" ADD CONSTRAINT "adjustments_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exceptions" ADD CONSTRAINT "exceptions_distributor_id_fkey" FOREIGN KEY ("distributor_id") REFERENCES "distributors"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exceptions" ADD CONSTRAINT "exceptions_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exceptions" ADD CONSTRAINT "exceptions_transaction_id_fkey" FOREIGN KEY ("transaction_id") REFERENCES "transactions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exceptions" ADD CONSTRAINT "exceptions_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exceptions" ADD CONSTRAINT "exceptions_opened_by_user_id_fkey" FOREIGN KEY ("opened_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exceptions" ADD CONSTRAINT "exceptions_resolved_by_user_id_fkey" FOREIGN KEY ("resolved_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exception_notes" ADD CONSTRAINT "exception_notes_exception_id_fkey" FOREIGN KEY ("exception_id") REFERENCES "exceptions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exception_notes" ADD CONSTRAINT "exception_notes_author_user_id_fkey" FOREIGN KEY ("author_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exception_evidence" ADD CONSTRAINT "exception_evidence_exception_id_fkey" FOREIGN KEY ("exception_id") REFERENCES "exceptions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ledger_events" ADD CONSTRAINT "ledger_events_distributor_id_fkey" FOREIGN KEY ("distributor_id") REFERENCES "distributors"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ledger_events" ADD CONSTRAINT "ledger_events_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ledger_events" ADD CONSTRAINT "ledger_events_transaction_id_fkey" FOREIGN KEY ("transaction_id") REFERENCES "transactions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ledger_events" ADD CONSTRAINT "ledger_events_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ledger_events" ADD CONSTRAINT "ledger_events_exception_id_fkey" FOREIGN KEY ("exception_id") REFERENCES "exceptions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ledger_events" ADD CONSTRAINT "ledger_events_actor_user_id_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "behaviour_snapshots" ADD CONSTRAINT "behaviour_snapshots_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "message_events" ADD CONSTRAINT "message_events_distributor_id_fkey" FOREIGN KEY ("distributor_id") REFERENCES "distributors"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "message_events" ADD CONSTRAINT "message_events_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "message_events" ADD CONSTRAINT "message_events_transaction_id_fkey" FOREIGN KEY ("transaction_id") REFERENCES "transactions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "message_events" ADD CONSTRAINT "message_events_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "payments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "message_events" ADD CONSTRAINT "message_events_exception_id_fkey" FOREIGN KEY ("exception_id") REFERENCES "exceptions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_distributor_id_fkey" FOREIGN KEY ("distributor_id") REFERENCES "distributors"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_actor_user_id_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
