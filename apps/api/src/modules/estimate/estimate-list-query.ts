// RX-70: the Estimates list's filters and its funnel, as Prisma where
// clauses. `expired` is never stored: an open estimate whose last valid day
// is before the business's today reads as expired, so each status filter
// is written against `valid_until` too.
import { Prisma } from '@prisma/client';
import {
  addDaysToDate,
  ESTIMATE_EXPIRING_SOON_DAYS,
  ESTIMATE_OPEN_STATUSES,
  type EstimateStatus,
} from '@ocopus/domain';
import type { PrismaService } from 'src/modules/prisma';
import type {
  EstimateFunnelDto,
  EstimateListQueryDto,
} from './dto/estimate.dto';
import { dateValue } from './estimate-present';

type Where = Prisma.EstimateWhereInput;

const OPEN = [...ESTIMATE_OPEN_STATUSES];

/** The where for one shown status on `today`. */
export function statusWhere(status: EstimateStatus, today: string): Where {
  const day = dateValue(today);
  if (status === 'expired') {
    return { status: { in: OPEN }, validUntil: { lt: day } };
  }
  if ((OPEN as string[]).includes(status)) {
    return { status, validUntil: { gte: day } };
  }
  return { status };
}

function expiryWhere(
  expiry: EstimateListQueryDto['expiry'],
  today: string,
): Where {
  if (expiry === 'expired') return statusWhere('expired', today);
  if (expiry === 'expiring') {
    return {
      status: { in: OPEN },
      validUntil: {
        gte: dateValue(today),
        lte: dateValue(addDaysToDate(today, ESTIMATE_EXPIRING_SOON_DAYS)),
      },
    };
  }
  return {};
}

export function listWhere(
  scope: { businessId: string; createdBy?: string },
  q: EstimateListQueryDto,
  today: string,
): Where {
  const and: Where[] = [scope];
  if (q.status) and.push(statusWhere(q.status, today));
  if (q.expiry) and.push(expiryWhere(q.expiry, today));
  if (q.customerId) and.push({ customerId: q.customerId });
  if (q.orderId) and.push({ convertedOrderId: q.orderId });
  const term = q.q?.trim();
  if (term) and.push({ number: { contains: term, mode: 'insensitive' } });
  return { AND: and };
}

type Bucket = {
  status: string;
  _count: { _all: number };
  _sum: { total: Prisma.Decimal | null };
};

function tally(rows: readonly Bucket[], statuses: readonly string[]) {
  let n = 0;
  let value = new Prisma.Decimal(0);
  for (const r of rows) {
    if (!statuses.includes(r.status)) continue;
    n += r._count._all;
    if (r._sum.total) value = value.plus(r._sum.total);
  }
  return { n, value };
}

/**
 * Counts per shown status for the caller's scope (all time), and for those
 * who may see money totals the open and converted values. STAFF get counts
 * of their own only and never a value. Two grouped reads: in date and past
 * their date (an open one there is expired).
 */
export async function listFunnel(
  prisma: PrismaService,
  scope: { businessId: string; createdBy?: string },
  today: string,
  seeTotals: boolean,
): Promise<EstimateFunnelDto> {
  const day = dateValue(today);
  const group = (validUntil: Prisma.DateTimeFilter) =>
    prisma.estimate.groupBy({
      by: ['status'],
      where: { ...scope, validUntil },
      _count: { _all: true },
      _sum: { total: true },
    }) as unknown as Promise<Bucket[]>;
  const [live, past, everSent, everAccepted] = await Promise.all([
    group({ gte: day }),
    group({ lt: day }),
    prisma.estimate.count({
      where: {
        ...scope,
        OR: [
          { sentAt: { not: null } },
          { status: { in: ['accepted', 'declined', 'converted'] } },
        ],
      },
    }),
    prisma.estimate.count({
      where: {
        ...scope,
        OR: [{ acceptedAt: { not: null } }, { status: 'converted' }],
      },
    }),
  ]);
  const all = [...live, ...past];
  const open = tally(live, OPEN);
  const converted = tally(all, ['converted']);
  return {
    made: tally(all, ['draft', 'sent', 'accepted', 'declined', 'converted']).n,
    everSent,
    everAccepted,
    open: open.n,
    sent: tally(live, ['sent']).n,
    accepted: tally(live, ['accepted']).n,
    converted: converted.n,
    declined: tally(all, ['declined']).n,
    expired: tally(past, OPEN).n,
    openValue: seeTotals ? open.value.toFixed(2) : null,
    convertedValue: seeTotals ? converted.value.toFixed(2) : null,
  };
}
