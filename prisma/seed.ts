/**
 * Seeds the deterministic demo dataset.
 *
 *   npm run db:seed
 *   SEED_NOW="$(date -u +%Y-%m-%dT%H:%M:%S.000Z)" npm run db:seed
 *
 * This file is only a CLI. The dataset is built by `src/demo/seedData.ts`
 * (pure) and written by `src/demo/seedWriter.ts`. Re-running is safe and
 * produces byte-identical rows.
 */
import process from 'node:process';
import 'dotenv/config';
import { createPrismaClient } from '../src/db/client.ts';
import {
  buildSeedData,
  DEMO_ADMIN_EMAIL,
  DEMO_OPERATOR_EMAIL,
  DEMO_PASSWORD,
  resolveSeedNow,
} from '../src/demo/seedData.ts';
import { reseed } from '../src/demo/seedWriter.ts';
import { formatNaira } from '../src/domain/money.ts';

const prisma = createPrismaClient();

async function main(): Promise<void> {
  const now = resolveSeedNow(process.env.SEED_NOW);
  const data = buildSeedData(now);

  console.log(`[seed] building history relative to ${now.toISOString()}`);
  const truncated = await reseed(prisma, data);
  console.log(`[seed] truncated ${truncated} tables, wrote fresh dataset`);

  // Summary read back from the database, so the output reflects what was
  // actually persisted rather than what was intended.
  const counts = {
    users: await prisma.user.count(),
    customers: await prisma.customer.count(),
    transactions: await prisma.transaction.count(),
    paymentEvents: await prisma.paymentEvent.count(),
    payments: await prisma.payment.count(),
    allocations: await prisma.allocation.count(),
    adjustments: await prisma.adjustment.count(),
    exceptions: await prisma.exception.count(),
    ledgerEvents: await prisma.ledgerEvent.count(),
    snapshots: await prisma.behaviourSnapshot.count(),
    messages: await prisma.messageEvent.count(),
    auditEvents: await prisma.auditEvent.count(),
  };

  console.log('[seed] rows written:');
  for (const [label, count] of Object.entries(counts)) {
    console.log(`         ${label.padEnd(16)} ${count}`);
  }

  const accounts = await prisma.creditAccount.findMany({
    include: { customer: { select: { name: true } } },
    orderBy: { customer: { name: 'asc' } },
  });

  console.log('[seed] outstanding exposure:');
  let total = 0n;
  for (const account of accounts) {
    total += account.exposureMinor;
    console.log(
      `         ${account.customer.name.padEnd(26)} ${formatNaira(account.exposureMinor).padStart(14)}` +
        `  of ${formatNaira(account.creditLimitMinor)} limit`,
    );
  }
  console.log(`         ${'TOTAL'.padEnd(26)} ${formatNaira(total).padStart(14)}`);

  const unmatched = await prisma.payment.count({ where: { matchStatus: 'UNMATCHED' } });
  const openExceptions = await prisma.exception.count({
    where: { status: { in: ['OPEN', 'UNDER_REVIEW'] } },
  });
  console.log(`[seed] payments awaiting review: ${unmatched}`);
  console.log(`[seed] open exceptions:          ${openExceptions}`);
  console.log('[seed] development-only credentials (never use in a real deployment):');
  console.log(`         ADMIN     ${DEMO_ADMIN_EMAIL}    password: ${DEMO_PASSWORD}`);
  console.log(`         OPERATOR  ${DEMO_OPERATOR_EMAIL}  password: ${DEMO_PASSWORD}`);
}

try {
  await main();
  console.log('[seed] done');
} catch (error) {
  console.error('[seed] failed:', error);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
