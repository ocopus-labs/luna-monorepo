// CH-6: the rows the order is written with: its discounts, its own trail,
// the kitchen target time, commission, the initial status and the plan
// limit, all worked out before the transaction opens.
import { v4 as uuidv4 } from 'uuid';
import type { OfflineContext } from 'src/lib/sync/offline-context';
import { defaultTargetMinutes } from '../order-target-time';
import { appOrderFacts } from './app-facts';
import type {
  OrderAuditEntry,
  OrderDiscount,
  OrderPricing,
  OrderTimestamps,
} from '../interfaces';
import type { SalespeopleOnOrder } from '../interfaces/order-service.interface';
import type {
  CreateApproval,
  CreateBasis,
  CreateOrderDeps,
  CreatePricing,
  CreateRecords,
} from '../interfaces/order-create.interface';

/** Who approved the manual discount: a manager's grant or a device PIN. */
const approvedByFields = (a: CreateApproval) => ({
  ...(a.approval && { approvedBy: a.approval.approverUserId }),
  ...(a.offlineApprovedBy && { approvedBy: a.offlineApprovedBy }),
});

function discountsAppliedOf(
  b: CreateBasis,
  priced: CreatePricing,
): OrderDiscount[] {
  const { promos, pricing } = priced;
  const discount = b.place.dto.discount;
  if (promos.coupon) {
    return [
      {
        id: uuidv4(),
        code: promos.coupon.terms.code,
        couponId: promos.coupon.terms.couponId,
        type: 'fixed',
        value: pricing.discountAmount,
        amount: pricing.discountAmount,
        reason: 'coupon',
      },
    ];
  }
  if (!discount) return [];
  return [
    {
      id: uuidv4(),
      code: discount.code,
      type: discount.type,
      value: discount.value,
      amount: pricing.discountAmount,
      reason: discount.reason,
      ...approvedByFields(priced.approval),
    },
  ];
}

/**
 * RX-20: the salesperson (an id), line discounts taken off, and any
 * salesperson a synced offline sale named who isn't on the team; RX-21: the
 * schemes the sale got and what they took off.
 */
const saleDetails = (
  sales: SalespeopleOnOrder | null,
  pricing: OrderPricing,
) => ({
  ...(sales?.salesStaffId && { salesStaffId: sales.salesStaffId }),
  ...(pricing.lineDiscountAmount && {
    lineDiscountAmount: pricing.lineDiscountAmount,
  }),
  ...(pricing.promotionAmount && {
    promotionAmount: pricing.promotionAmount,
    promotionIds: (pricing.promotions ?? []).map((p) => p.id),
  }),
  ...(sales?.dropped.length && { salespeopleDropped: sales.dropped }),
});

const approvalDetails = (a: CreateApproval) => ({
  ...(a.approval && { discountApprovedBy: a.approval.approverUserId }),
  ...(a.offlineApprovedBy && {
    discountApprovedBy: a.offlineApprovedBy,
    approval: 'offline_device_pin',
  }),
});

const captureDetails = (offline: OfflineContext | undefined) =>
  offline && {
    source: offline.online ? 'online' : 'offline',
    capturedAt: offline.capturedAt.toISOString(),
    deviceId: offline.deviceId,
    commandId: offline.commandId,
  };

/** The order's own trail, opened with `order.create`. */
function createTrailOf(
  b: CreateBasis,
  priced: CreatePricing,
): OrderAuditEntry[] {
  return [
    {
      action: 'order.create',
      performedBy: b.req.staffId || 'customer',
      performedAt: b.start.now,
      details: {
        orderType: b.place.dto.orderType,
        itemCount: b.start.items.length,
        ...saleDetails(b.lines.sales, priced.pricing),
        ...approvalDetails(priced.approval),
        ...captureDetails(b.req.offline),
        ...appOrderFacts(b.app),
      },
    },
  ];
}

/**
 * Kitchen target time (BE-DR-05): the caller's estimate, else the longest
 * line prep time, else a default. Appointment checkouts bill work already
 * done, so they get none.
 */
function estimatedCompletionOf(b: CreateBasis): Date | null {
  const targetMinutes =
    b.req.options?.orderSource === 'appointment'
      ? null
      : defaultTargetMinutes(
          b.place.dto.estimatedMinutes,
          b.start.items.map((i) => i.menuItemId),
          b.lines.menu.items,
        );
  return targetMinutes != null
    ? new Date(b.req.now.getTime() + targetMinutes * 60000)
    : null;
}

/**
 * Rates are resolved before the transaction opens; the arithmetic is pure
 * (`commission.calculator`). RX-20: an appointment checkout earns by who
 * performed each line (the salon rule); a till sale by its salespeople
 * (retail rules, net taxable).
 */
function earningsOf(
  b: CreateBasis,
  pricing: OrderPricing,
  deps: CreateOrderDeps,
) {
  const performedBy = b.req.options?.performedBy;
  return performedBy?.some(Boolean)
    ? deps.resolveCommissions(
        b.req.businessId,
        b.start.items,
        b.lines.menu.items,
        performedBy,
      )
    : deps.resolveSalesCommissions(
        b.req.businessId,
        b.start.items,
        pricing,
        b.lines.menu.items,
        b.lines.sales,
      );
}

/**
 * An order of only ready-to-serve lines (a water bottle, a cola) has
 * nothing for the kitchen: it is `ready` as it is placed.
 */
function settleInitialStatus(
  b: CreateBasis,
  rows: { timestamps: OrderTimestamps; auditTrail: OrderAuditEntry[] },
  deps: CreateOrderDeps,
): 'active' | 'ready' {
  const derived = deps.deriveOrderStatus(
    b.start.items,
    'active',
    b.place.dto.orderType,
  );
  if (derived !== 'ready') return 'active';
  rows.timestamps.readyAt = b.start.now;
  rows.auditTrail.push({
    action: 'order.auto_status_ready',
    performedBy: 'system',
    performedAt: b.start.now,
    details: { trigger: 'ready_to_serve', previousStatus: 'active' },
  });
  return 'ready';
}

export async function buildCreateRecords(
  b: CreateBasis,
  priced: CreatePricing,
  deps: CreateOrderDeps,
): Promise<CreateRecords> {
  const timestamps: OrderTimestamps = { placedAt: b.start.now };
  const discountsApplied = discountsAppliedOf(b, priced);
  const auditTrail = createTrailOf(b, priced);
  const estimatedCompletionTime = estimatedCompletionOf(b);
  const earnings = await earningsOf(b, priced.pricing, deps);
  const rows = { timestamps, auditTrail };
  const initialStatus = settleInitialStatus(b, rows, deps);
  // The plan limit, resolved before the transaction (the cached access
  // state carries it on staff routes), so the counter is one statement.
  const quotaHint =
    b.req.context?.quota ?? (await deps.orderQuotaHint(b.req.businessId));
  return {
    timestamps,
    discountsApplied,
    auditTrail,
    estimatedCompletionTime,
    earnings,
    initialStatus,
    quotaHint,
  };
}
