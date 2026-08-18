/**
 * Writes the deterministic dataset into a database.
 *
 * Separated from `prisma/seed.ts` (the CLI) so tests can seed an isolated
 * schema and verify that seeding twice produces identical data — the property
 * the whole "reset and replay the demo" story depends on.
 */
import { databaseUrl, schemaFromUrl } from '../db/client.ts';
import type { PrismaClient } from '../generated/prisma/client.ts';
import type { SeedData } from './seedData.ts';

/**
 * Resolves the schema to operate on.
 *
 * Raw SQL below is schema-QUALIFIED rather than relying on `current_schema()`.
 * Prisma's driver adapter qualifies its own generated queries from its `schema`
 * option but never issues `SET search_path`, so raw statements would otherwise
 * inherit whatever the session last pointed at — which, on the bundled PGlite
 * server with its shared session, can be a schema that no longer exists.
 */
function resolveSchema(schema?: string): string {
  return schema ?? schemaFromUrl(databaseUrl());
}

/**
 * Empties every table.
 *
 * TRUNCATE rather than DELETE, because the historical tables reject DELETE by
 * design (see the `ledger_integrity` migration). PostgreSQL does not fire
 * row-level triggers for TRUNCATE, which makes this the one deliberate
 * administrative reset path. No application code path can reach it.
 */
export async function truncateAll(prisma: PrismaClient, schema?: string): Promise<number> {
  const target = resolveSchema(schema);
  const tables = await prisma.$queryRaw<{ table_name: string }[]>`
    SELECT table_name
    FROM information_schema.tables
    WHERE table_schema = ${target}
      AND table_type = 'BASE TABLE'
      AND table_name <> '_prisma_migrations'
  `;
  if (tables.length === 0) {
    throw new Error(
      `No tables found in schema "${target}". Run \`npm run db:deploy\` first ` +
        '(and `npm run pg` in another terminal).',
    );
  }
  const list = tables.map((t) => `"${target}"."${t.table_name}"`).join(', ');
  await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${list} RESTART IDENTITY CASCADE`);
  return tables.length;
}

/**
 * Inserts the dataset in foreign-key order, inside one transaction, so a
 * failure leaves no half-seeded database behind.
 */
export async function writeSeedData(prisma: PrismaClient, data: SeedData): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await tx.distributor.create({ data: data.distributor });
    await tx.user.createMany({ data: data.users });
    await tx.customer.createMany({ data: data.customers });
    await tx.customerChannel.createMany({ data: data.channels });
    await tx.creditAccount.createMany({ data: data.creditAccounts });
    await tx.transaction.createMany({ data: data.transactions });
    await tx.transactionLineItem.createMany({ data: data.lineItems });
    // Payment events before payments (payments carry the FK), and payments
    // before allocations (the allocation trigger reads payments.customer_id).
    await tx.paymentEvent.createMany({ data: data.paymentEvents });
    await tx.payment.createMany({ data: data.payments });
    await tx.allocation.createMany({ data: data.allocations });
    await tx.exception.createMany({ data: data.exceptions });
    await tx.exceptionNote.createMany({ data: data.exceptionNotes });
    await tx.exceptionEvidence.createMany({ data: data.exceptionEvidence });
    await tx.adjustment.createMany({ data: data.adjustments });
    // Ledger events last: they reference transactions, payments and exceptions.
    await tx.ledgerEvent.createMany({ data: data.ledgerEvents });
    await tx.behaviourSnapshot.createMany({ data: data.behaviourSnapshots });
    await tx.messageEvent.createMany({ data: data.messageEvents });
    await tx.auditEvent.createMany({ data: data.auditEvents });
  });
}

/** Truncate, then write. The full reset-and-seed cycle. */
export async function reseed(
  prisma: PrismaClient,
  data: SeedData,
  options?: { schema?: string },
): Promise<number> {
  const truncated = await truncateAll(prisma, options?.schema);
  await writeSeedData(prisma, data);
  return truncated;
}
