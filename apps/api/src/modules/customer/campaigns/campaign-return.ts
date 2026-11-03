// UI-4e: the last step of a campaign's funnel (the campaign page's funnel
// chart): how many people the email reached came back and ordered within
// 14 days of it. A count of distinct recipients, no ids, names or contact
// details; tenant-scoped on `business_id` twice (recipients and orders). It
// says "came back", not "because of the email": there is no link from an
// order to an email, so it is a return rate, not attribution.
import { Prisma } from '@prisma/client';
import type { PrismaService } from 'src/modules/prisma';

/** Days after a recipient's email that an order counts as coming back. */
export const CAMPAIGN_RETURN_DAYS = 14;

export interface CampaignReturn {
  days: number;
  /** Recipients sent the email who placed an order within `days` of it. */
  customers: number;
  /** Some recipients' windows are still open, so the figure can still grow. */
  open: boolean;
}

type ReturnRow = { customers: bigint | number; open: boolean | null };

export function foldReturn(row: ReturnRow | undefined): CampaignReturn {
  return {
    days: CAMPAIGN_RETURN_DAYS,
    customers: Number(row?.customers ?? 0),
    open: Boolean(row?.open),
  };
}

/**
 * Distinct `sent` recipients of one campaign with a not cancelled, not
 * refunded, not deleted order in this business from the moment their email went out to
 * `CAMPAIGN_RETURN_DAYS` later. `null` before anything was sent. Uses the
 * `(campaign_id, status)` and `(business_id, customer_id, status)` indexes.
 */
export async function campaignReturn(
  prisma: Pick<PrismaService, '$queryRaw'>,
  businessId: string,
  campaignId: string,
  sendStartedAt: Date | null,
  now: Date = new Date(),
): Promise<CampaignReturn | null> {
  if (!sendStartedAt) return null;
  const days = CAMPAIGN_RETURN_DAYS;
  const rows = await prisma.$queryRaw<ReturnRow[]>(Prisma.sql`
      SELECT
        COUNT(*) FILTER (WHERE EXISTS (
          SELECT 1 FROM orders o
          WHERE o.business_id = ${businessId}
            AND o.customer_id = r.customer_id
            AND o.deleted_at IS NULL
            AND o.status NOT IN ('cancelled', 'refunded')
            AND o.created_at >= r.sent_at
            AND o.created_at < r.sent_at + make_interval(days => ${days})
        )) AS customers,
        BOOL_OR(r.sent_at + make_interval(days => ${days}) > ${now}) AS open
      FROM campaign_recipients r
      WHERE r.business_id = ${businessId}
        AND r.campaign_id = ${campaignId}
        AND r.status = 'sent'
        AND r.sent_at IS NOT NULL`);
  return foldReturn(rows[0]);
}
