/**
 * Deterministic demo dataset.
 *
 * This module is PURE: it builds the entire demo world as plain data and
 * touches no database, no filesystem and no clock. `prisma/seed.ts` is the
 * only thing that writes it. Keeping the two apart means the dataset's
 * internal consistency is testable without Postgres.
 *
 * DETERMINISM
 * -----------
 *  - Every id is derived from a stable string via SHA-256 (`idFor`), so ids
 *    are identical across runs and readable in a database console.
 *  - Every timestamp is a fixed offset from the `now` argument. Nothing calls
 *    `Date.now()`.
 *  - The password hash uses a fixed salt (demo credentials only).
 *
 * Running the seed twice therefore produces byte-identical rows, which is what
 * lets the demo be reset and replayed on stage without drift.
 *
 * DOCUMENTED ASSUMPTIONS (PRD §10 requires these to be explicit)
 * -------------------------------------------------------------
 *  - The sector is building materials, matching the PRD's own worked example:
 *    Adeyemi Wholesale supplying Grace Retail & Trading, 200 bags of cement at
 *    ₦600,000, a ₦300,000 part payment, and a 12-bag short-delivery dispute
 *    worth ₦36,000.
 *  - Three customers, per PRD §14, each chosen to exercise a different path:
 *      Grace Retail & Trading  — long, healthy history; the partial-payment
 *                                and dispute demo.
 *      Chidi Building Supplies — history of late settlement, exposure rising
 *                                and payments stopped: the anomaly-alert demo.
 *      Northgate Contractors   — too new to score; demonstrates the FR-G2
 *                                minimum-history gate refusing a Trust Score.
 *  - One payment arrives that cannot be attributed to any customer, so the
 *    unmatched review queue (FR-D4) has content on first load.
 *  - All figures are synthetic. They are internally consistent but they are
 *    not real trading data.
 */
import { createHash } from 'node:crypto';
import { hashPasswordWithSalt } from '../auth/password.ts';
import { addDays, MS_PER_DAY } from '../domain/clock.ts';
import { fromNaira, type Minor, ZERO } from '../domain/money.ts';

/**
 * Default instant the demo history is built backwards from. Pinned so seeding
 * is reproducible; override with SEED_NOW to sit the history relative to a
 * real "now" before a live demo.
 */
export const DEMO_EPOCH = '2026-08-18T09:00:00.000Z';

/**
 * Password for every seeded user. DEVELOPMENT AND DEMO ONLY — these accounts
 * exist so the team and the judges can sign in to a freshly seeded database.
 * Never seed these into a real deployment.
 */
export const DEMO_PASSWORD = 'demo1234';

/** Seeded account emails (documented in docs/AUTH.md). */
export const DEMO_ADMIN_EMAIL = 'admin@syncstore.local';
export const DEMO_OPERATOR_EMAIL = 'operator@syncstore.local';

/**
 * Salt prefix for seeded passwords.
 *
 * Real accounts get a random salt from `hashPassword`. Seeded accounts derive a
 * FIXED salt per email instead, purely so reseeding produces byte-identical
 * rows (see tests/integration/seed-determinism.test.ts). Predictable salts are
 * acceptable only because these are throwaway demo credentials.
 */
const DEMO_SALT_PREFIX = 'syncstore-demo-salt';

/**
 * Derives a stable UUID from a readable key, e.g. `idFor('txn:grace:1006')`.
 * Deterministic and collision-resistant, and it keeps the dataset legible
 * instead of littered with hand-typed UUIDs.
 */
export function idFor(key: string): string {
  const digest = createHash('sha256').update(`syncstore:${key}`).digest();
  const bytes = Buffer.from(digest.subarray(0, 16));
  bytes.writeUInt8((bytes.readUInt8(6) & 0x0f) | 0x50, 6); // version nibble
  bytes.writeUInt8((bytes.readUInt8(8) & 0x3f) | 0x80, 8); // RFC 4122 variant
  const hex = bytes.toString('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20, 32),
  ].join('-');
}

/**
 * Hashes a seeded password deterministically, using the same scrypt
 * implementation the login path verifies against (`src/auth/password.ts`).
 * The salt is derived per email so the two demo users do not share one.
 */
export function hashDemoPassword(password: string, saltKey: string): string {
  return hashPasswordWithSalt(password, `${DEMO_SALT_PREFIX}:${saltKey}`);
}

// ---------------------------------------------------------------------------
// Row shapes — deliberately structural rather than importing Prisma types, so
// this module stays free of generated-code coupling.
// ---------------------------------------------------------------------------

/** A value that can round-trip through a Postgres `jsonb` column. */
export type JsonValue =
  | string
  | number
  | boolean
  | null
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

export type JsonObject = { readonly [key: string]: JsonValue };

export type SeedDistributor = {
  id: string;
  name: string;
  slug: string;
  currency: string;
  timezone: string;
  businessCategory: string;
  createdAt: Date;
  updatedAt: Date;
};

export type SeedUser = {
  id: string;
  distributorId: string;
  email: string;
  name: string;
  passwordHash: string;
  role: 'ADMIN' | 'OPERATOR';
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
};

export type SeedCustomer = {
  id: string;
  distributorId: string;
  name: string;
  externalRef: string;
  businessType: string;
  address: string;
  status: 'ACTIVE' | 'INACTIVE';
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
};

export type SeedChannel = {
  id: string;
  customerId: string;
  kind: 'PHONE' | 'WHATSAPP' | 'BANK_PAYER_REF';
  value: string;
  isPrimary: boolean;
  verified: boolean;
  createdAt: Date;
  updatedAt: Date;
};

export type SeedCreditAccount = {
  id: string;
  customerId: string;
  creditLimitMinor: Minor;
  exposureMinor: Minor;
  unappliedCreditMinor: Minor;
  termsDays: number;
  state: 'ACTIVE' | 'ON_HOLD' | 'CLOSED';
  createdAt: Date;
  updatedAt: Date;
};

export type SeedTransaction = {
  id: string;
  distributorId: string;
  customerId: string;
  invoiceRef: string;
  description: string;
  amountMinor: Minor;
  amountPaidMinor: Minor;
  amountCreditedMinor: Minor;
  status: 'OPEN' | 'PARTIALLY_PAID' | 'SETTLED' | 'CANCELLED';
  termsDays: number;
  issuedAt: Date;
  dueDate: Date;
  sourceRef: string | null;
  createdByUserId: string;
  cancelledAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

export type SeedLineItem = {
  id: string;
  transactionId: string;
  position: number;
  description: string;
  quantity: number;
  unitPriceMinor: Minor;
  lineTotalMinor: Minor;
  createdAt: Date;
  updatedAt: Date;
};

export type SeedPaymentEvent = {
  id: string;
  distributorId: string;
  idempotencyKey: string;
  provider: string;
  providerEventId: string;
  kind: 'PAYMENT_RECEIVED' | 'PAYMENT_PENDING' | 'PAYMENT_REVERSED' | 'PAYMENT_FAILED';
  outcome: 'ACCEPTED' | 'DUPLICATE' | 'REJECTED';
  payloadRaw: JsonObject;
  referencedPaymentId: string | null;
  occurredAt: Date;
  receivedAt: Date;
};

export type SeedPayment = {
  id: string;
  distributorId: string;
  customerId: string | null;
  paymentEventId: string;
  amountMinor: Minor;
  allocatedMinor: Minor;
  currency: string;
  payerRef: string;
  narration: string;
  externalRef: string | null;
  matchStatus:
    | 'PENDING'
    | 'UNMATCHED'
    | 'SUGGESTED'
    | 'PARTIALLY_ALLOCATED'
    | 'MATCHED'
    | 'REVERSED'
    | 'FAILED';
  matchConfidence: string | null;
  occurredAt: Date;
  reversedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

export type SeedAllocation = {
  id: string;
  paymentId: string;
  transactionId: string;
  amountMinor: Minor;
  createdByUserId: string | null;
  reversesAllocationId: string | null;
  reason: string | null;
  createdAt: Date;
};

export type SeedAdjustment = {
  id: string;
  distributorId: string;
  customerId: string;
  transactionId: string | null;
  exceptionId: string | null;
  kind: 'CREDIT_NOTE' | 'WRITE_OFF' | 'CASH_COLLECTION' | 'CORRECTION';
  direction: 'CREDIT' | 'DEBIT';
  amountMinor: Minor;
  reason: string;
  createdByUserId: string;
  createdAt: Date;
};

export type SeedException = {
  id: string;
  distributorId: string;
  customerId: string;
  transactionId: string | null;
  paymentId: string | null;
  type: 'SHORT_DELIVERY' | 'DAMAGED_GOODS' | 'WRONG_QUANTITY' | 'AMBIGUOUS_PAYMENT' | 'OTHER';
  status: 'OPEN' | 'UNDER_REVIEW' | 'RESOLVED_UPHELD' | 'RESOLVED_REJECTED' | 'WITHDRAWN';
  claimedAmountMinor: Minor | null;
  reason: string;
  resolutionNote: string | null;
  openedByUserId: string;
  resolvedByUserId: string | null;
  openedAt: Date;
  resolvedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

export type SeedExceptionNote = {
  id: string;
  exceptionId: string;
  authorUserId: string;
  body: string;
  createdAt: Date;
};

export type SeedExceptionEvidence = {
  id: string;
  exceptionId: string;
  label: string;
  ref: string;
  createdAt: Date;
};

export type SeedLedgerEvent = {
  distributorId: string;
  customerId: string | null;
  transactionId: string | null;
  paymentId: string | null;
  exceptionId: string | null;
  type:
    | 'TRANSACTION_CREATED'
    | 'TRANSACTION_CANCELLED'
    | 'PAYMENT_RECEIVED'
    | 'PAYMENT_ALLOCATED'
    | 'PAYMENT_UNALLOCATED'
    | 'PAYMENT_REVERSED'
    | 'PAYMENT_FAILED'
    | 'ADJUSTMENT_POSTED'
    | 'EXCEPTION_OPENED'
    | 'EXCEPTION_RESOLVED'
    | 'CREDIT_LIMIT_CHANGED';
  amountMinor: Minor | null;
  payload: JsonObject;
  actorUserId: string | null;
  dedupeKey: string;
  occurredAt: Date;
  recordedAt: Date;
};

export type SeedBehaviourSnapshot = {
  id: string;
  customerId: string;
  computedAt: Date;
  status: 'SCORED' | 'INSUFFICIENT_HISTORY';
  score: number | null;
  band: 'HIGH_RISK' | 'WATCH' | 'GOOD' | 'STRONG' | null;
  factors: JsonObject;
  facts: JsonObject;
  transactionCount: number;
  tenureDays: number;
  createdAt: Date;
};

export type SeedMessageEvent = {
  id: string;
  distributorId: string;
  customerId: string;
  direction: 'OUTBOUND' | 'INBOUND';
  template:
    | 'PAYMENT_CONFIRMATION'
    | 'PARTIAL_PAYMENT_CONFIRMATION'
    | 'BALANCE_SUMMARY'
    | 'STATEMENT_RESPONSE'
    | 'DISPUTE_ACKNOWLEDGEMENT'
    | null;
  channel: 'PHONE' | 'WHATSAPP' | 'BANK_PAYER_REF';
  address: string;
  body: string;
  payload: JsonObject;
  status: 'QUEUED' | 'SENT' | 'DELIVERED' | 'FAILED';
  transactionId: string | null;
  paymentId: string | null;
  exceptionId: string | null;
  createdAt: Date;
};

export type SeedAuditEvent = {
  id: string;
  distributorId: string;
  actorUserId: string;
  action: string;
  entityType: string;
  entityId: string;
  before?: JsonObject;
  after?: JsonObject;
  requestId: string;
  createdAt: Date;
};

export type SeedData = {
  now: Date;
  distributor: SeedDistributor;
  users: SeedUser[];
  customers: SeedCustomer[];
  channels: SeedChannel[];
  creditAccounts: SeedCreditAccount[];
  transactions: SeedTransaction[];
  lineItems: SeedLineItem[];
  paymentEvents: SeedPaymentEvent[];
  payments: SeedPayment[];
  allocations: SeedAllocation[];
  adjustments: SeedAdjustment[];
  exceptions: SeedException[];
  exceptionNotes: SeedExceptionNote[];
  exceptionEvidence: SeedExceptionEvidence[];
  ledgerEvents: SeedLedgerEvent[];
  behaviourSnapshots: SeedBehaviourSnapshot[];
  messageEvents: SeedMessageEvent[];
  auditEvents: SeedAuditEvent[];
};

// ---------------------------------------------------------------------------
// Declarative history. Each entry says what happened and when, relative to
// `now`. Balances are derived from these facts, never typed in by hand.
// ---------------------------------------------------------------------------

type SettlementSpec = {
  /** Days before `now` the payment landed. */
  paidDaysAgo: number;
  /** Naira paid. Omit for an obligation with no payment at all. */
  naira: number;
};

type ObligationSpec = {
  key: string;
  invoiceRef: string;
  description: string;
  naira: number;
  issuedDaysAgo: number;
  /** Zero, one or more payments against this obligation. */
  settlements: SettlementSpec[];
  lineItems?: { description: string; quantity: number; unitNaira: number }[];
};

type CustomerSpec = {
  key: string;
  name: string;
  externalRef: string;
  businessType: string;
  address: string;
  phone: string;
  payerRef: string;
  creditLimitNaira: number;
  termsDays: number;
  onboardedDaysAgo: number;
  obligations: ObligationSpec[];
};

const CUSTOMER_SPECS: CustomerSpec[] = [
  {
    // Healthy, long-running relationship. Carries the PRD's worked example.
    key: 'grace',
    name: 'Grace Retail & Trading',
    externalRef: 'GRT-001',
    businessType: 'Building materials retailer',
    address: '14 Ijaiye Road, Ogba, Lagos',
    phone: '+2348030000001',
    payerRef: 'GRACE RETAIL AND TRADING LTD',
    creditLimitNaira: 1_500_000,
    termsDays: 14,
    onboardedDaysAgo: 130,
    obligations: [
      {
        key: 'inv-1001',
        invoiceRef: 'INV-1001',
        description: '150 bags cement, 40 bundles roofing sheets',
        naira: 450_000,
        issuedDaysAgo: 120,
        settlements: [{ paidDaysAgo: 110, naira: 450_000 }],
      },
      {
        key: 'inv-1002',
        invoiceRef: 'INV-1002',
        description: '90 bags cement, assorted fittings',
        naira: 380_000,
        issuedDaysAgo: 98,
        settlements: [{ paidDaysAgo: 86, naira: 380_000 }],
      },
      {
        key: 'inv-1003',
        invoiceRef: 'INV-1003',
        description: '180 bags cement',
        naira: 520_000,
        issuedDaysAgo: 75,
        settlements: [{ paidDaysAgo: 64, naira: 520_000 }],
      },
      {
        key: 'inv-1004',
        invoiceRef: 'INV-1004',
        description: '200 bags cement, 25 bundles roofing sheets',
        naira: 610_000,
        issuedDaysAgo: 52,
        settlements: [{ paidDaysAgo: 40, naira: 610_000 }],
      },
      {
        key: 'inv-1005',
        invoiceRef: 'INV-1005',
        description: '100 bags cement',
        naira: 295_000,
        issuedDaysAgo: 28,
        settlements: [{ paidDaysAgo: 17, naira: 295_000 }],
      },
      {
        // The PRD's example ledger, exactly: ₦600,000 obligation, ₦300,000
        // paid, ₦300,000 outstanding, 12 bags short under review.
        key: 'inv-1006',
        invoiceRef: 'INV-1006',
        description: '200 bags cement',
        naira: 600_000,
        issuedDaysAgo: 9,
        settlements: [{ paidDaysAgo: 4, naira: 300_000 }],
        lineItems: [{ description: 'Dangote cement 50kg bag', quantity: 200, unitNaira: 3_000 }],
      },
    ],
  },
  {
    // Deteriorating: settled late twice, exposure now climbing, payments have
    // stopped. This is the relationship the anomaly detector will flag.
    key: 'chidi',
    name: 'Chidi Building Supplies',
    externalRef: 'CBS-002',
    businessType: 'Contractor supply',
    address: '7 Zik Avenue, Awka, Anambra',
    phone: '+2348030000002',
    payerRef: 'CHIDI BUILDING SUPPLIES',
    creditLimitNaira: 2_000_000,
    termsDays: 21,
    onboardedDaysAgo: 150,
    obligations: [
      {
        key: 'inv-2001',
        invoiceRef: 'INV-2001',
        description: '260 bags cement',
        naira: 780_000,
        issuedDaysAgo: 140,
        settlements: [{ paidDaysAgo: 126, naira: 780_000 }],
      },
      {
        key: 'inv-2002',
        invoiceRef: 'INV-2002',
        description: '300 bags cement, 60 bundles roofing sheets',
        naira: 940_000,
        issuedDaysAgo: 112,
        // 28 days to settle against 21-day terms: 7 days late.
        settlements: [{ paidDaysAgo: 84, naira: 940_000 }],
      },
      {
        key: 'inv-2003',
        invoiceRef: 'INV-2003',
        description: '380 bags cement',
        naira: 1_120_000,
        issuedDaysAgo: 70,
        // 32 days to settle: 11 days late.
        settlements: [{ paidDaysAgo: 38, naira: 1_120_000 }],
      },
      {
        key: 'inv-2004',
        invoiceRef: 'INV-2004',
        description: '280 bags cement, plumbing fittings',
        naira: 860_000,
        issuedDaysAgo: 35,
        // Part paid, then went quiet. Overdue.
        settlements: [{ paidDaysAgo: 30, naira: 200_000 }],
      },
      {
        key: 'inv-2005',
        invoiceRef: 'INV-2005',
        description: '240 bags cement',
        naira: 740_000,
        issuedDaysAgo: 12,
        settlements: [],
      },
    ],
  },
  {
    // Too new to score: 2 transactions, 20 days of history. Both FR-G2
    // thresholds (5 transactions / 30 days) are unmet.
    key: 'northgate',
    name: 'Northgate Contractors Ltd',
    externalRef: 'NGC-003',
    businessType: 'Building contractor',
    address: '22 Ahmadu Bello Way, Kaduna',
    phone: '+2348030000003',
    payerRef: 'NORTHGATE CONTRACTORS LTD',
    creditLimitNaira: 800_000,
    termsDays: 14,
    onboardedDaysAgo: 22,
    obligations: [
      {
        key: 'inv-3001',
        invoiceRef: 'INV-3001',
        description: '100 bags cement',
        naira: 310_000,
        issuedDaysAgo: 20,
        settlements: [{ paidDaysAgo: 12, naira: 310_000 }],
      },
      {
        key: 'inv-3002',
        invoiceRef: 'INV-3002',
        description: '140 bags cement',
        naira: 420_000,
        issuedDaysAgo: 5,
        settlements: [],
      },
    ],
  },
];

/** Builds the whole demo world as data. Pure. */
export function buildSeedData(now: Date): SeedData {
  const at = (daysAgo: number, hour = 10): Date => {
    const day = addDays(now, -daysAgo);
    return new Date(
      Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), hour, 0, 0, 0),
    );
  };

  const distributorId = idFor('distributor:adeyemi');
  const adminId = idFor('user:admin');
  const operatorId = idFor('user:operator');

  const distributorCreatedAt = at(180);

  const distributor: SeedDistributor = {
    id: distributorId,
    name: 'Adeyemi Wholesale',
    slug: 'adeyemi-wholesale',
    currency: 'NGN',
    timezone: 'Africa/Lagos',
    businessCategory: 'Building materials distribution',
    createdAt: distributorCreatedAt,
    updatedAt: distributorCreatedAt,
  };

  const users: SeedUser[] = [
    {
      id: adminId,
      distributorId,
      email: DEMO_ADMIN_EMAIL,
      name: 'Folake Adeyemi',
      passwordHash: hashDemoPassword(DEMO_PASSWORD, DEMO_ADMIN_EMAIL),
      role: 'ADMIN',
      isActive: true,
      createdAt: distributorCreatedAt,
      updatedAt: distributorCreatedAt,
    },
    {
      id: operatorId,
      distributorId,
      email: DEMO_OPERATOR_EMAIL,
      name: 'Musa Bello',
      passwordHash: hashDemoPassword(DEMO_PASSWORD, DEMO_OPERATOR_EMAIL),
      role: 'OPERATOR',
      isActive: true,
      createdAt: distributorCreatedAt,
      updatedAt: distributorCreatedAt,
    },
  ];

  const customers: SeedCustomer[] = [];
  const channels: SeedChannel[] = [];
  const creditAccounts: SeedCreditAccount[] = [];
  const transactions: SeedTransaction[] = [];
  const lineItems: SeedLineItem[] = [];
  const paymentEvents: SeedPaymentEvent[] = [];
  const payments: SeedPayment[] = [];
  const allocations: SeedAllocation[] = [];
  const adjustments: SeedAdjustment[] = [];
  const exceptions: SeedException[] = [];
  const exceptionNotes: SeedExceptionNote[] = [];
  const exceptionEvidence: SeedExceptionEvidence[] = [];
  const ledgerEvents: SeedLedgerEvent[] = [];
  const behaviourSnapshots: SeedBehaviourSnapshot[] = [];
  const messageEvents: SeedMessageEvent[] = [];
  const auditEvents: SeedAuditEvent[] = [];

  // Running credit totals per obligation, so projections are derived facts.
  const paidByTransaction = new Map<string, Minor>();
  const creditedByTransaction = new Map<string, Minor>();

  let providerSequence = 0;

  for (const spec of CUSTOMER_SPECS) {
    const customerId = idFor(`customer:${spec.key}`);
    const onboardedAt = at(spec.onboardedDaysAgo);

    customers.push({
      id: customerId,
      distributorId,
      name: spec.name,
      externalRef: spec.externalRef,
      businessType: spec.businessType,
      address: spec.address,
      status: 'ACTIVE',
      createdByUserId: adminId,
      createdAt: onboardedAt,
      updatedAt: onboardedAt,
    });

    channels.push(
      {
        id: idFor(`channel:${spec.key}:whatsapp`),
        customerId,
        kind: 'WHATSAPP',
        value: spec.phone,
        isPrimary: true,
        verified: true,
        createdAt: onboardedAt,
        updatedAt: onboardedAt,
      },
      {
        id: idFor(`channel:${spec.key}:payer`),
        customerId,
        kind: 'BANK_PAYER_REF',
        value: spec.payerRef,
        isPrimary: true,
        verified: true,
        createdAt: onboardedAt,
        updatedAt: onboardedAt,
      },
    );

    auditEvents.push({
      id: idFor(`audit:customer-created:${spec.key}`),
      distributorId,
      actorUserId: adminId,
      action: 'customer.created',
      entityType: 'Customer',
      entityId: customerId,
      after: { name: spec.name, externalRef: spec.externalRef },
      requestId: `seed-${spec.key}-onboard`,
      createdAt: onboardedAt,
    });

    for (const obligation of spec.obligations) {
      const transactionId = idFor(`txn:${spec.key}:${obligation.key}`);
      const issuedAt = at(obligation.issuedDaysAgo);
      const amountMinor = fromNaira(obligation.naira);

      paidByTransaction.set(transactionId, ZERO);
      creditedByTransaction.set(transactionId, ZERO);

      transactions.push({
        id: transactionId,
        distributorId,
        customerId,
        invoiceRef: obligation.invoiceRef,
        description: obligation.description,
        amountMinor,
        // Projections are patched in after all facts are collected.
        amountPaidMinor: ZERO,
        amountCreditedMinor: ZERO,
        status: 'OPEN',
        termsDays: spec.termsDays,
        issuedAt,
        dueDate: addDays(issuedAt, spec.termsDays),
        sourceRef: `WB-${obligation.invoiceRef}`,
        createdByUserId: operatorId,
        cancelledAt: null,
        createdAt: issuedAt,
        updatedAt: issuedAt,
      });

      obligation.lineItems?.forEach((item, index) => {
        lineItems.push({
          id: idFor(`line:${obligation.key}:${index}`),
          transactionId,
          position: index + 1,
          description: item.description,
          quantity: item.quantity,
          unitPriceMinor: fromNaira(item.unitNaira),
          lineTotalMinor: fromNaira(item.unitNaira) * BigInt(item.quantity),
          createdAt: issuedAt,
          updatedAt: issuedAt,
        });
      });

      ledgerEvents.push({
        distributorId,
        customerId,
        transactionId,
        paymentId: null,
        exceptionId: null,
        type: 'TRANSACTION_CREATED',
        amountMinor,
        payload: {
          invoiceRef: obligation.invoiceRef,
          description: obligation.description,
          amountMinor: amountMinor.toString(),
          termsDays: spec.termsDays,
          dueDate: addDays(issuedAt, spec.termsDays).toISOString(),
        },
        actorUserId: operatorId,
        dedupeKey: `seed:txn-created:${transactionId}`,
        occurredAt: issuedAt,
        recordedAt: issuedAt,
      });

      auditEvents.push({
        id: idFor(`audit:txn-created:${obligation.key}`),
        distributorId,
        actorUserId: operatorId,
        action: 'transaction.created',
        entityType: 'Transaction',
        entityId: transactionId,
        after: { invoiceRef: obligation.invoiceRef, amountMinor: amountMinor.toString() },
        requestId: `seed-${obligation.key}-create`,
        createdAt: issuedAt,
      });

      for (const [index, settlement] of obligation.settlements.entries()) {
        providerSequence += 1;
        const suffix = `${obligation.key}:${index}`;
        const paymentEventId = idFor(`pevent:${suffix}`);
        const paymentId = idFor(`payment:${suffix}`);
        const occurredAt = at(settlement.paidDaysAgo, 12);
        const paidMinor = fromNaira(settlement.naira);
        const fullySettles = paidMinor === amountMinor;

        paymentEvents.push({
          id: paymentEventId,
          distributorId,
          // The idempotency key a real provider would supply. Replaying the
          // seed reuses it, which is exactly the duplicate-suppression path.
          idempotencyKey: `sim-${obligation.invoiceRef}-${index}`,
          provider: 'simulator',
          providerEventId: `SIM-EVT-${String(providerSequence).padStart(5, '0')}`,
          kind: 'PAYMENT_RECEIVED',
          outcome: 'ACCEPTED',
          payloadRaw: {
            amountMinor: paidMinor.toString(),
            currency: 'NGN',
            payerRef: spec.payerRef,
            narration: `TRF ${spec.payerRef} ${obligation.invoiceRef}`,
            occurredAt: occurredAt.toISOString(),
          },
          referencedPaymentId: null,
          occurredAt,
          receivedAt: occurredAt,
        });

        payments.push({
          id: paymentId,
          distributorId,
          customerId,
          paymentEventId,
          amountMinor: paidMinor,
          allocatedMinor: paidMinor,
          currency: 'NGN',
          payerRef: spec.payerRef,
          narration: `TRF ${spec.payerRef} ${obligation.invoiceRef}`,
          externalRef: obligation.invoiceRef,
          matchStatus: 'MATCHED',
          // Rule R2: exact invoice reference present in the narration.
          matchConfidence: '0.950',
          occurredAt,
          reversedAt: null,
          createdAt: occurredAt,
          updatedAt: occurredAt,
        });

        allocations.push({
          id: idFor(`alloc:${suffix}`),
          paymentId,
          transactionId,
          amountMinor: paidMinor,
          // Null author = allocated automatically by reconciliation.
          createdByUserId: null,
          reversesAllocationId: null,
          reason: null,
          createdAt: occurredAt,
        });

        paidByTransaction.set(
          transactionId,
          (paidByTransaction.get(transactionId) ?? ZERO) + paidMinor,
        );

        ledgerEvents.push(
          {
            distributorId,
            customerId,
            transactionId: null,
            paymentId,
            exceptionId: null,
            type: 'PAYMENT_RECEIVED',
            amountMinor: paidMinor,
            payload: {
              payerRef: spec.payerRef,
              narration: `TRF ${spec.payerRef} ${obligation.invoiceRef}`,
              amountMinor: paidMinor.toString(),
              provider: 'simulator',
            },
            actorUserId: null,
            dedupeKey: `seed:payment-received:${paymentId}`,
            occurredAt,
            recordedAt: occurredAt,
          },
          {
            distributorId,
            customerId,
            transactionId,
            paymentId,
            exceptionId: null,
            type: 'PAYMENT_ALLOCATED',
            amountMinor: paidMinor,
            payload: {
              invoiceRef: obligation.invoiceRef,
              amountMinor: paidMinor.toString(),
              rule: 'R2_INVOICE_REF_IN_NARRATION',
              confidence: '0.950',
              fullySettles,
            },
            actorUserId: null,
            dedupeKey: `seed:payment-allocated:${paymentId}:${transactionId}`,
            occurredAt,
            recordedAt: occurredAt,
          },
        );

        // Customer-facing confirmation for the most recent settlement only,
        // so the seeded WhatsApp thread stays readable.
        if (obligation.key === 'inv-1006') {
          messageEvents.push({
            id: idFor(`msg:confirm:${suffix}`),
            distributorId,
            customerId,
            direction: 'OUTBOUND',
            template: 'PARTIAL_PAYMENT_CONFIRMATION',
            channel: 'WHATSAPP',
            address: spec.phone,
            body:
              'Payment received: NGN 300,000.00. Current outstanding balance: NGN 300,000.00. ' +
              'Reply STATEMENT for a full statement.',
            payload: {
              provider: 'simulated-whatsapp',
              to: spec.phone,
              type: 'text',
              invoiceRef: obligation.invoiceRef,
            },
            status: 'DELIVERED',
            transactionId,
            paymentId,
            exceptionId: null,
            createdAt: new Date(occurredAt.getTime() + 60_000),
          });
        }
      }
    }

    creditAccounts.push({
      id: idFor(`credit:${spec.key}`),
      customerId,
      creditLimitMinor: fromNaira(spec.creditLimitNaira),
      exposureMinor: ZERO, // patched below
      unappliedCreditMinor: ZERO,
      termsDays: spec.termsDays,
      state: 'ACTIVE',
      createdAt: onboardedAt,
      updatedAt: onboardedAt,
    });

    ledgerEvents.push({
      distributorId,
      customerId,
      transactionId: null,
      paymentId: null,
      exceptionId: null,
      type: 'CREDIT_LIMIT_CHANGED',
      amountMinor: fromNaira(spec.creditLimitNaira),
      payload: {
        previousLimitMinor: '0',
        newLimitMinor: fromNaira(spec.creditLimitNaira).toString(),
        reason: 'Initial credit relationship established',
      },
      actorUserId: adminId,
      dedupeKey: `seed:credit-limit:${customerId}`,
      occurredAt: onboardedAt,
      recordedAt: onboardedAt,
    });
  }

  // -------------------------------------------------------------------------
  // Exceptions
  // -------------------------------------------------------------------------

  const graceId = idFor('customer:grace');
  const chidiId = idFor('customer:chidi');
  const graceCement = idFor('txn:grace:inv-1006');
  const chidiLate = idFor('txn:chidi:inv-2002');
  const gracePhone = '+2348030000001';

  // The PRD's worked example: 12 of 200 bags short on delivery, ₦36,000,
  // still under review. Deliberately unresolved so the demo can resolve it.
  const shortDeliveryId = idFor('exception:grace:short-delivery');
  const shortDeliveryOpenedAt = at(3, 9);
  exceptions.push({
    id: shortDeliveryId,
    distributorId,
    customerId: graceId,
    transactionId: graceCement,
    paymentId: null,
    type: 'SHORT_DELIVERY',
    status: 'UNDER_REVIEW',
    claimedAmountMinor: fromNaira(36_000),
    reason: '12 bags short on delivery of 200 bags against INV-1006.',
    resolutionNote: null,
    openedByUserId: operatorId,
    resolvedByUserId: null,
    openedAt: shortDeliveryOpenedAt,
    resolvedAt: null,
    createdAt: shortDeliveryOpenedAt,
    updatedAt: shortDeliveryOpenedAt,
  });

  exceptionNotes.push({
    id: idFor('note:grace:short-delivery:1'),
    exceptionId: shortDeliveryId,
    authorUserId: operatorId,
    body: 'Customer reports 188 bags received against 200 invoiced. Driver waybill requested.',
    createdAt: shortDeliveryOpenedAt,
  });

  exceptionEvidence.push({
    id: idFor('evidence:grace:short-delivery:1'),
    exceptionId: shortDeliveryId,
    label: 'Delivery waybill',
    ref: 'WB-INV-1006',
    createdAt: shortDeliveryOpenedAt,
  });

  ledgerEvents.push({
    distributorId,
    customerId: graceId,
    transactionId: graceCement,
    paymentId: null,
    exceptionId: shortDeliveryId,
    type: 'EXCEPTION_OPENED',
    amountMinor: fromNaira(36_000),
    payload: {
      type: 'SHORT_DELIVERY',
      claimedAmountMinor: fromNaira(36_000).toString(),
      reason: '12 bags short on delivery of 200 bags against INV-1006.',
    },
    actorUserId: operatorId,
    dedupeKey: `seed:exception-opened:${shortDeliveryId}`,
    occurredAt: shortDeliveryOpenedAt,
    recordedAt: shortDeliveryOpenedAt,
  });

  messageEvents.push({
    id: idFor('msg:dispute-ack:grace'),
    distributorId,
    customerId: graceId,
    direction: 'OUTBOUND',
    template: 'DISPUTE_ACKNOWLEDGEMENT',
    channel: 'WHATSAPP',
    address: gracePhone,
    body:
      'We have logged your report of 12 bags short on INV-1006 (NGN 36,000.00). ' +
      'It is under review and your balance will be updated if the claim is upheld.',
    payload: { provider: 'simulated-whatsapp', to: gracePhone, type: 'text' },
    status: 'DELIVERED',
    transactionId: graceCement,
    paymentId: null,
    exceptionId: shortDeliveryId,
    createdAt: new Date(shortDeliveryOpenedAt.getTime() + 120_000),
  });

  messageEvents.push({
    id: idFor('msg:inbound:grace:balance'),
    distributorId,
    customerId: graceId,
    direction: 'INBOUND',
    template: null,
    channel: 'WHATSAPP',
    address: gracePhone,
    body: 'BALANCE',
    payload: { provider: 'simulated-whatsapp', from: gracePhone, type: 'text' },
    status: 'DELIVERED',
    transactionId: null,
    paymentId: null,
    exceptionId: null,
    createdAt: at(2, 8),
  });

  messageEvents.push({
    id: idFor('msg:balance:grace'),
    distributorId,
    customerId: graceId,
    direction: 'OUTBOUND',
    template: 'BALANCE_SUMMARY',
    channel: 'WHATSAPP',
    address: gracePhone,
    body:
      'Adeyemi Wholesale — outstanding balance: NGN 300,000.00 on INV-1006, due in 5 days. ' +
      '1 item under review.',
    payload: { provider: 'simulated-whatsapp', to: gracePhone, type: 'text' },
    status: 'DELIVERED',
    transactionId: graceCement,
    paymentId: null,
    exceptionId: null,
    createdAt: new Date(at(2, 8).getTime() + 30_000),
  });

  // A closed dispute, so the resolved branch of the workflow has an example
  // and the dispute-behaviour factor has both outcomes to read.
  const damagedId = idFor('exception:chidi:damaged');
  const damagedOpenedAt = at(90, 9);
  const damagedResolvedAt = at(88, 15);
  exceptions.push({
    id: damagedId,
    distributorId,
    customerId: chidiId,
    transactionId: chidiLate,
    paymentId: null,
    type: 'DAMAGED_GOODS',
    status: 'RESOLVED_REJECTED',
    claimedAmountMinor: fromNaira(45_000),
    reason: '15 bags reported water-damaged on delivery of INV-2002.',
    resolutionNote:
      'Waybill signed clean on delivery and photographs dated two days later. Claim declined.',
    openedByUserId: operatorId,
    resolvedByUserId: adminId,
    openedAt: damagedOpenedAt,
    resolvedAt: damagedResolvedAt,
    createdAt: damagedOpenedAt,
    updatedAt: damagedResolvedAt,
  });

  exceptionNotes.push({
    id: idFor('note:chidi:damaged:1'),
    exceptionId: damagedId,
    authorUserId: adminId,
    body: 'Waybill signed clean. Declining claim; no credit note issued.',
    createdAt: damagedResolvedAt,
  });

  ledgerEvents.push(
    {
      distributorId,
      customerId: chidiId,
      transactionId: chidiLate,
      paymentId: null,
      exceptionId: damagedId,
      type: 'EXCEPTION_OPENED',
      amountMinor: fromNaira(45_000),
      payload: {
        type: 'DAMAGED_GOODS',
        claimedAmountMinor: fromNaira(45_000).toString(),
        reason: '15 bags reported water-damaged on delivery of INV-2002.',
      },
      actorUserId: operatorId,
      dedupeKey: `seed:exception-opened:${damagedId}`,
      occurredAt: damagedOpenedAt,
      recordedAt: damagedOpenedAt,
    },
    {
      distributorId,
      customerId: chidiId,
      transactionId: chidiLate,
      paymentId: null,
      exceptionId: damagedId,
      type: 'EXCEPTION_RESOLVED',
      // Rejected: no ledger value moves.
      amountMinor: null,
      payload: {
        resolution: 'RESOLVED_REJECTED',
        note: 'Waybill signed clean on delivery. Claim declined; no credit note issued.',
        creditNotePosted: false,
      },
      actorUserId: adminId,
      dedupeKey: `seed:exception-resolved:${damagedId}`,
      occurredAt: damagedResolvedAt,
      recordedAt: damagedResolvedAt,
    },
  );

  // -------------------------------------------------------------------------
  // A cash collection taken outside the payment rail, so Adjustment has a
  // worked example and one obligation is settled by two different mechanisms.
  // -------------------------------------------------------------------------

  const chidiPartial = idFor('txn:chidi:inv-2004');
  const cashCollectionAt = at(26, 14);
  const cashMinor = fromNaira(60_000);

  adjustments.push({
    id: idFor('adjustment:chidi:cash'),
    distributorId,
    customerId: chidiId,
    transactionId: chidiPartial,
    exceptionId: null,
    kind: 'CASH_COLLECTION',
    direction: 'CREDIT',
    amountMinor: cashMinor,
    reason: 'Cash collected on site by sales representative against INV-2004.',
    createdByUserId: adminId,
    createdAt: cashCollectionAt,
  });

  creditedByTransaction.set(
    chidiPartial,
    (creditedByTransaction.get(chidiPartial) ?? ZERO) + cashMinor,
  );

  ledgerEvents.push({
    distributorId,
    customerId: chidiId,
    transactionId: chidiPartial,
    paymentId: null,
    exceptionId: null,
    type: 'ADJUSTMENT_POSTED',
    amountMinor: cashMinor,
    payload: {
      kind: 'CASH_COLLECTION',
      direction: 'CREDIT',
      amountMinor: cashMinor.toString(),
      reason: 'Cash collected on site by sales representative against INV-2004.',
    },
    actorUserId: adminId,
    dedupeKey: `seed:adjustment:${idFor('adjustment:chidi:cash')}`,
    occurredAt: cashCollectionAt,
    recordedAt: cashCollectionAt,
  });

  auditEvents.push({
    id: idFor('audit:adjustment:chidi:cash'),
    distributorId,
    actorUserId: adminId,
    action: 'adjustment.posted',
    entityType: 'Adjustment',
    entityId: idFor('adjustment:chidi:cash'),
    after: { kind: 'CASH_COLLECTION', amountMinor: cashMinor.toString() },
    requestId: 'seed-chidi-cash-collection',
    createdAt: cashCollectionAt,
  });

  // -------------------------------------------------------------------------
  // An unattributable payment, so the review queue (FR-D4) is not empty on
  // first load. Confidence sits below the review floor, so it is deliberately
  // left unassigned rather than guessed at.
  // -------------------------------------------------------------------------

  const orphanEventId = idFor('pevent:orphan');
  const orphanPaymentId = idFor('payment:orphan');
  const orphanAt = at(2, 11);
  const orphanMinor = fromNaira(150_000);

  paymentEvents.push({
    id: orphanEventId,
    distributorId,
    idempotencyKey: 'sim-UNMATCHED-0001',
    provider: 'simulator',
    providerEventId: 'SIM-EVT-90001',
    kind: 'PAYMENT_RECEIVED',
    outcome: 'ACCEPTED',
    payloadRaw: {
      amountMinor: orphanMinor.toString(),
      currency: 'NGN',
      payerRef: 'BLESSING STORES ENT',
      narration: 'TRF FROM BLESSING STORES ENT',
      occurredAt: orphanAt.toISOString(),
    },
    referencedPaymentId: null,
    occurredAt: orphanAt,
    receivedAt: orphanAt,
  });

  payments.push({
    id: orphanPaymentId,
    distributorId,
    customerId: null,
    paymentEventId: orphanEventId,
    amountMinor: orphanMinor,
    allocatedMinor: ZERO,
    currency: 'NGN',
    payerRef: 'BLESSING STORES ENT',
    narration: 'TRF FROM BLESSING STORES ENT',
    externalRef: null,
    matchStatus: 'UNMATCHED',
    matchConfidence: '0.000',
    occurredAt: orphanAt,
    reversedAt: null,
    createdAt: orphanAt,
    updatedAt: orphanAt,
  });

  ledgerEvents.push({
    distributorId,
    customerId: null,
    transactionId: null,
    paymentId: orphanPaymentId,
    exceptionId: null,
    type: 'PAYMENT_RECEIVED',
    amountMinor: orphanMinor,
    payload: {
      payerRef: 'BLESSING STORES ENT',
      narration: 'TRF FROM BLESSING STORES ENT',
      amountMinor: orphanMinor.toString(),
      matchOutcome: 'UNMATCHED',
      confidence: '0.000',
      note: 'No candidate customer above the review floor; queued for human review.',
    },
    actorUserId: null,
    dedupeKey: `seed:payment-received:${orphanPaymentId}`,
    occurredAt: orphanAt,
    recordedAt: orphanAt,
  });

  // -------------------------------------------------------------------------
  // Derive projections from the facts collected above.
  // -------------------------------------------------------------------------

  const exposureByCustomer = new Map<string, Minor>();

  for (const transaction of transactions) {
    const paid = paidByTransaction.get(transaction.id) ?? ZERO;
    const credited = creditedByTransaction.get(transaction.id) ?? ZERO;
    const settled = paid + credited;

    transaction.amountPaidMinor = paid;
    transaction.amountCreditedMinor = credited;
    transaction.status =
      settled === ZERO ? 'OPEN' : settled >= transaction.amountMinor ? 'SETTLED' : 'PARTIALLY_PAID';

    const outstanding = transaction.amountMinor - settled;
    if (outstanding > ZERO) {
      exposureByCustomer.set(
        transaction.customerId,
        (exposureByCustomer.get(transaction.customerId) ?? ZERO) + outstanding,
      );
    }
  }

  for (const account of creditAccounts) {
    account.exposureMinor = exposureByCustomer.get(account.customerId) ?? ZERO;
  }

  // -------------------------------------------------------------------------
  // One behaviour snapshot, for the customer that cannot be scored.
  //
  // Only the INSUFFICIENT_HISTORY branch is seeded on purpose: the Trust Score
  // formula is Phase 6 work, and inventing scores here would put fabricated
  // numbers in the database that the real scorer would later contradict. This
  // row needs no formula — it is the FR-G2 gate refusing to produce one.
  // -------------------------------------------------------------------------

  const northgateId = idFor('customer:northgate');
  const northgateTransactions = transactions.filter((t) => t.customerId === northgateId).length;
  const northgateSpec = CUSTOMER_SPECS.find((s) => s.key === 'northgate');
  const northgateTenureDays = northgateSpec?.onboardedDaysAgo ?? 0;

  behaviourSnapshots.push({
    id: idFor('snapshot:northgate:gate'),
    customerId: northgateId,
    computedAt: now,
    status: 'INSUFFICIENT_HISTORY',
    score: null,
    band: null,
    factors: {
      gate: {
        rule: 'FR-G2',
        minTransactions: 5,
        minTenureDays: 30,
        observedTransactions: northgateTransactions,
        observedTenureDays: northgateTenureDays,
        explanation:
          `Trust Score withheld: ${northgateTransactions} of 5 transactions and ` +
          `${northgateTenureDays} of 30 days of history.`,
      },
    },
    facts: {
      transactionCount: northgateTransactions,
      tenureDays: northgateTenureDays,
      note: 'Gate inputs only. Full behavioural facts are assembled in the scoring phase.',
    },
    transactionCount: northgateTransactions,
    tenureDays: northgateTenureDays,
    createdAt: now,
  });

  // Ledger events must be inserted in chronological order so `seq` is a
  // meaningful timeline. Ties break on dedupe key for a stable total order.
  ledgerEvents.sort(
    (a, b) =>
      a.occurredAt.getTime() - b.occurredAt.getTime() || a.dedupeKey.localeCompare(b.dedupeKey),
  );

  return {
    now,
    distributor,
    users,
    customers,
    channels,
    creditAccounts,
    transactions,
    lineItems,
    paymentEvents,
    payments,
    allocations,
    adjustments,
    exceptions,
    exceptionNotes,
    exceptionEvidence,
    ledgerEvents,
    behaviourSnapshots,
    messageEvents,
    auditEvents,
  };
}

/** Resolves the instant the dataset is built from. */
export function resolveSeedNow(raw: string | undefined): Date {
  const value = raw?.trim();
  if (!value) return new Date(DEMO_EPOCH);
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw new RangeError(`SEED_NOW is not a valid date: "${value}"`);
  }
  return parsed;
}

export { MS_PER_DAY };
