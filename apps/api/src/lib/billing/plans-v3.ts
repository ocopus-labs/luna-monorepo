import { planSlugFamily } from '@ocopus/domain';
import type { Prisma } from '@prisma/client';
import { writePlatformAudit, type PlatformAuditTx } from './platform-audit';

/**
 * Pricing v3 plan limits (`tmp-inv/pricing-v3/IMPLEMENTATION.md` §2.3,
 * PLANS.md §10): one source for the seed and for `scripts/sync-plans-v3.ts`,
 * which applies them to plan rows that already exist (preview, staging,
 * prod). Plain functions, no `@Injectable` (src/lib).
 */

export type PlanV3Limits = {
  /** Paired shared devices; -1 = unlimited. */
  maxDevices: number;
  /** Campaign emails per business-local month; -1 unlimited, 0 none. */
  campaignEmailsPerPeriod: number;
  /** Assistant messages per month, only where v3 sets it (Growth taster). */
  aiMessagesPerPeriod?: number;
};

export const PLANS_V3_LIMITS: Readonly<Record<string, PlanV3Limits>> = {
  free: { maxDevices: 1, campaignEmailsPerPeriod: 0 },
  starter: { maxDevices: 3, campaignEmailsPerPeriod: 0 },
  growth: { maxDevices: -1, campaignEmailsPerPeriod: 0, aiMessagesPerPeriod: 50 },
  pro: { maxDevices: -1, campaignEmailsPerPeriod: 2000 },
  enterprise: { maxDevices: -1, campaignEmailsPerPeriod: -1 },
};

/** The one-line theme of each tier (PLANS.md §0), the seeded descriptions. */
export const PLANS_V3_DESCRIPTIONS: Readonly<Record<string, string>> = {
  free: 'Run the counter: billing, KOT, tables and GST on one device',
  starter: 'Take orders from every table and online',
  growth: 'Run the kitchen, the stock and the regulars',
  pro: 'Automate, own the brand, never stop',
  enterprise: 'Run a chain',
};

type PlanLimitRow = {
  id: string;
  slug: string;
  status: string;
  maxDevices: number;
  campaignEmailsPerPeriod: number;
  aiMessagesPerPeriod: number;
};

/**
 * Pure: the changes v3 makes to one plan row, or null when it already
 * matches (or isn't a v3 family, or is archived). Every active version of a
 * family (`pro`, `pro-v2`) gets its family's limits.
 */
export function planV3Changes(
  row: PlanLimitRow,
): Partial<Pick<PlanLimitRow, 'maxDevices' | 'campaignEmailsPerPeriod' | 'aiMessagesPerPeriod'>> | null {
  if (row.status !== 'active') return null;
  const want = PLANS_V3_LIMITS[planSlugFamily(row.slug)];
  if (!want) return null;
  const out: Partial<Record<'maxDevices' | 'campaignEmailsPerPeriod' | 'aiMessagesPerPeriod', number>> = {};
  if (row.maxDevices !== want.maxDevices) out.maxDevices = want.maxDevices;
  if (row.campaignEmailsPerPeriod !== want.campaignEmailsPerPeriod) {
    out.campaignEmailsPerPeriod = want.campaignEmailsPerPeriod;
  }
  if (
    want.aiMessagesPerPeriod !== undefined &&
    row.aiMessagesPerPeriod !== want.aiMessagesPerPeriod
  ) {
    out.aiMessagesPerPeriod = want.aiMessagesPerPeriod;
  }
  return Object.keys(out).length ? out : null;
}

export type PlansV3SyncPrisma = {
  subscriptionPlan: Pick<
    Prisma.TransactionClient['subscriptionPlan'],
    'findMany' | 'update'
  >;
  $transaction: <T>(fn: (tx: Prisma.TransactionClient) => Promise<T>) => Promise<T>;
} & PlatformAuditTx;

export interface PlansV3SyncResult {
  dryRun: boolean;
  checked: number;
  changed: Array<{ slug: string; fields: string[] }>;
}

/**
 * Apply `PLANS_V3_LIMITS` to the existing active plan rows. Idempotent: a
 * second run changes nothing. Each change is one transaction with a
 * platform audit row (`plan.v3_sync`, no actor). A deliberate pricing
 * decision, so it doesn't go through the D22 version freeze; the businesses
 * that would lose something get P3 grants before P4 enforces the limits.
 */
export async function syncPlansV3(
  prisma: PlansV3SyncPrisma,
  opts: { dryRun?: boolean } = {},
): Promise<PlansV3SyncResult> {
  const rows = await prisma.subscriptionPlan.findMany({
    select: {
      id: true,
      slug: true,
      status: true,
      maxDevices: true,
      campaignEmailsPerPeriod: true,
      aiMessagesPerPeriod: true,
    },
    orderBy: [{ sortOrder: 'asc' }, { version: 'asc' }],
  });
  const result: PlansV3SyncResult = {
    dryRun: !!opts.dryRun,
    checked: rows.length,
    changed: [],
  };
  for (const row of rows) {
    const changes = planV3Changes(row);
    if (!changes) continue;
    const fields = Object.keys(changes);
    result.changed.push({ slug: row.slug, fields });
    if (opts.dryRun) continue;
    await prisma.$transaction(async (tx) => {
      await tx.subscriptionPlan.update({ where: { id: row.id }, data: changes });
      const before: Record<string, number> = {};
      for (const f of fields) before[f] = row[f as keyof typeof changes] as number;
      await writePlatformAudit(tx, {
        actorUserId: null,
        action: 'plan.v3_sync',
        targetType: 'plan',
        targetId: row.id,
        reason: 'Pricing v3 plan limits',
        before: { slug: row.slug, ...before },
        after: { slug: row.slug, ...(changes as Record<string, number>) },
      });
    });
  }
  return result;
}
