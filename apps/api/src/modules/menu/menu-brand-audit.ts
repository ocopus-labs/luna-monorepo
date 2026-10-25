import { redactAuditDetails } from 'src/lib/common/utils/audit-redaction.util';
import { TenantContext } from 'src/lib/tenant';
import type { PrismaService } from 'src/modules/prisma';

type AuditContext = { ipAddress?: string; userAgent?: string };

/**
 * CAT-8: the audit rows of a brand (HQ) catalog write: one tenant row on
 * every member outlet whose menu it changed (same currency as the brand
 * catalog, LOC-1 read scope; franchise-plan §4 "outlet-touching mutations
 * write a tenant audit row on the outlet"), `details.franchiseId` naming
 * the brand. Cross-tenant by design: the HQ route already checked franchise
 * access, and only the franchise's members get a row.
 */
export async function auditBrandMembers(
  prisma: PrismaService,
  franchiseId: string,
  userId: string,
  action: string,
  resource: string,
  resourceId: string | null,
  details: Record<string, unknown>,
  context?: AuditContext,
): Promise<void> {
  const safe = redactAuditDetails({ ...details, franchiseId, brand: true });
  await TenantContext.runCrossTenant(async () => {
    const members = await prisma.$queryRaw<{ id: string }[]>`
      SELECT b.id FROM businesses b
        JOIN catalogs c ON c.franchise_id = b.franchise_id AND c.currency = b.currency
       WHERE b.franchise_id = ${franchiseId}`;
    if (!members.length) return;
    await prisma.auditLog.createMany({
      data: members.map((m) => ({
        businessId: m.id,
        userId,
        action,
        resource,
        resourceId,
        details: safe,
        ipAddress: context?.ipAddress ?? null,
        userAgent: context?.userAgent ?? null,
      })),
    });
  });
}
