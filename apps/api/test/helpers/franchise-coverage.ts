import type { PrismaService } from 'src/modules/prisma/prisma.service';

/**
 * RX-36: HQ writes need an outlet on Enterprise (franchise-plan §3.2), so
 * real-database e2e runs that exercise HQ give their test outlets a
 * `franchise` comp grant first. pos_test only; the rows go with the
 * business (cascade) in each spec's cleanup.
 */
export async function coverOutlets(
  prisma: PrismaService,
  businessIds: readonly string[],
): Promise<void> {
  if (!/\/pos_test(\?|$)/.test(process.env.DATABASE_URL ?? '')) {
    throw new Error('coverOutlets refuses any database but pos_test');
  }
  await prisma.businessFeatureGrant.createMany({
    data: businessIds.map((businessId) => ({
      businessId,
      slug: 'franchise',
      source: 'comp',
      expiresAt: new Date(Date.now() + 365 * 86_400_000),
      createdBy: 'test:franchise-coverage',
    })),
    skipDuplicates: true,
  });
}

/** Every outlet currently in these franchises (see `coverOutlets`). */
export async function coverFranchises(
  prisma: PrismaService,
  franchiseIds: readonly string[],
): Promise<void> {
  const outlets = await prisma.business.findMany({
    where: { franchiseId: { in: [...franchiseIds] } },
    select: { id: true },
  });
  await coverOutlets(
    prisma,
    outlets.map((o) => o.id),
  );
}
