// CH-9: OrderService.applyOfflineDiscountPolicy (offline-write-brief §9,
// §6.7 as built), its statements unchanged.
import {
  offlineDiscountFigures,
  offlineDiscountVerdict,
  STAFF_MAX_DISCOUNT_PERCENT,
} from '@ocopus/domain';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { roundMoney } from 'src/lib/payments';
import {
  offlineCapUsed,
  type OfflineContext,
} from 'src/lib/sync/offline-context';
import type { PrismaService } from 'src/modules/prisma';
import type { OfflineDiscountRequest } from '../interfaces/order-pricing.interface';
import { assertDiscountAllowed } from './discount-rules';

type Verdict = ReturnType<typeof offlineDiscountVerdict>;

/** Outside the caps (only a tampered device gets there): flagged for the owner. */
function flagOverCap(
  offline: OfflineContext,
  verdict: Verdict,
  used: number,
): void {
  const approver = offline.approver ?? null;
  offline.flags.add('discount_over_offline_cap');
  offline.notes.discountOverCap = {
    percent: Math.round(verdict.percent * 100) / 100,
    amount: roundMoney(verdict.amount),
    usedThisPeriod: used,
    ...(approver && { approvedBy: approver.userId }),
  };
}

/**
 * An offline discount. Ranges are checked as online. Up to the STAFF 20 %
 * nothing else applies. Above it, the approver's caps (a valid device-PIN
 * approval) or else the actor's own grant caps bound the percentage and the
 * amount, and the device's approvals this offline period are counted
 * against `approvePerPeriod`. Outside them the discount is still applied,
 * because the bill was paid, and flagged `discount_over_offline_cap`.
 * Returns the approver's id, credited only when the approval was needed
 * (the actor's own caps didn't cover it).
 */
export async function applyOfflineDiscountPolicy(
  prisma: PrismaService,
  req: OfflineDiscountRequest,
): Promise<string | null> {
  const { businessId, offline, discount, subtotal } = req;
  // Range only: the role cap is replaced by the grant's caps below.
  assertDiscountAllowed(discount, subtotal, {
    role: USER_ROLES.RESTAURANT_OWNER,
  });
  const figures = offlineDiscountFigures(discount, subtotal);
  if (figures.percent <= STAFF_MAX_DISCOUNT_PERCENT + 0.001) return null;

  const approver = offline.approver ?? null;
  const used = await offlineCapUsed(
    prisma,
    businessId,
    offline,
    'discount_above_staff',
  );
  // OFF-07: the same verdict the device reached before capture (shared in
  // `@ocopus/domain`): the actor's own caps, or else a valid approver's,
  // and the device's period total.
  const verdict = offlineDiscountVerdict({
    discount,
    subtotal,
    actorCaps: offline.grantStaff?.caps,
    approverCaps: approver?.caps ?? null,
    limits: offline.grant?.claims.limits,
    usedThisPeriod: used,
  });
  if (!verdict.within) flagOverCap(offline, verdict, used);
  offline.cap = {
    bucket: 'discount_above_staff',
    amount: roundMoney(verdict.amount),
  };
  return approver && !verdict.ownOk ? approver.userId : null;
}
