import type { PrismaService } from 'src/modules/prisma/prisma.service';

/**
 * Test cleanup for real-database e2e runs (pos_test only). `audit_logs` is
 * append-only at the database (compliance PR-6): rows inside the one-year
 * term can't be deleted, and the business FK is RESTRICT. This lifts the
 * guard for one transaction (`luna.audit_maintenance`) to remove a test
 * business's audit rows and its chain head, so the business can go too.
 * Never use it outside tests.
 */
export async function deleteTestAuditRows(
  prisma: PrismaService,
  businessIds: string[],
): Promise<void> {
  if (!/\/pos_test(\?|$)/.test(process.env.DATABASE_URL ?? '')) {
    throw new Error('deleteTestAuditRows refuses any database but pos_test');
  }
  await prisma.$transaction([
    prisma.$queryRaw`SELECT set_config('luna.audit_maintenance', 'on', true)`,
    prisma.auditLog.deleteMany({
      where: { businessId: { in: businessIds } },
    }),
    prisma.auditChainHead.deleteMany({
      where: { chainKey: { in: businessIds.map((id) => `business:${id}`) } },
    }),
  ]);
}

/**
 * RX-34: the same for franchise audit rows (`franchise_audit_logs` is
 * append-only too) and their `franchise:<id>` chain heads. pos_test only.
 */
export async function deleteTestFranchiseAuditRows(
  prisma: PrismaService,
  franchiseIds: string[],
): Promise<void> {
  if (!/\/pos_test(\?|$)/.test(process.env.DATABASE_URL ?? '')) {
    throw new Error(
      'deleteTestFranchiseAuditRows refuses any database but pos_test',
    );
  }
  await prisma.$transaction([
    prisma.$queryRaw`SELECT set_config('luna.audit_maintenance', 'on', true)`,
    prisma.franchiseAuditLog.deleteMany({
      where: { franchiseId: { in: franchiseIds } },
    }),
    prisma.auditChainHead.deleteMany({
      where: { chainKey: { in: franchiseIds.map((id) => `franchise:${id}`) } },
    }),
  ]);
}
