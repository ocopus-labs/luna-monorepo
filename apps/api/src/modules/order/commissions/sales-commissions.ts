// CH-10: what each salesperson or performer earns on an order
// (OrderService.resolveSalesCommissions / resolveCommissions /
// syncSalesCommissionsTx, unchanged): the rates loaded, then the pure
// calculator (`calculateCommissions`).
import type { Prisma } from '@prisma/client';
import {
  calculateCommissions,
  type CommissionEarning,
  type CommissionRate,
} from 'src/lib/commission';
import { orderLineValues } from 'src/lib/orders/returns';
import type { PrismaService } from 'src/modules/prisma';
import type { OrderItem } from '../interfaces';
import type {
  CommissionCatalogItem,
  CommissionResync,
  PerformedCommissionRequest,
  SalesCommissionRequest,
} from '../interfaces/order-commission.interface';
import type { SalespeopleOnOrder } from '../interfaces/order-service.interface';
import type { RepricedOrderRef } from '../interfaces/order-call-options.interface';
import type { Tx } from '../interfaces/order-status.interface';
import {
  memberRate,
  namesSalesperson,
  resolveSalespeople,
} from './salespeople-on-order';

type CategoryRatesDb = Pick<Prisma.TransactionClient, 'commissionCategoryRate'>;

function catalogRate(
  catalog: CommissionCatalogItem | undefined,
): CommissionRate | null {
  if (!catalog?.commissionType || catalog.commissionValue == null) return null;
  return {
    type: catalog.commissionType as CommissionRate['type'],
    value: catalog.commissionValue,
  };
}

function categoryIdsOf(items: readonly OrderItem[]): string[] {
  const ids = items
    .map((i) => i.categoryId)
    .filter((c): c is string => typeof c === 'string' && c !== '');
  return [...new Set(ids)];
}

/** `commission_category_rates` for the lines' categories (this outlet). */
async function categoryRates(
  db: CategoryRatesDb,
  businessId: string,
  items: readonly OrderItem[],
): Promise<Map<string, CommissionRate>> {
  const categoryIds = categoryIdsOf(items);
  const rows = categoryIds.length
    ? await db.commissionCategoryRate.findMany({
        where: { businessId, categoryId: { in: categoryIds } },
        select: { categoryId: true, rateType: true, rateValue: true },
      })
    : [];
  return new Map<string, CommissionRate>(
    rows.map((r) => [
      r.categoryId,
      {
        type: r.rateType as CommissionRate['type'],
        value: Number(r.rateValue),
      },
    ]),
  );
}

function staffRatesOf(
  sales: SalespeopleOnOrder,
): Record<string, CommissionRate | null> {
  const staffRates: Record<string, CommissionRate | null> = {};
  for (const m of sales.members.values()) staffRates[m.memberId] = m.rate;
  return staffRates;
}

/**
 * RX-20 retail rules (retail-erp-plan §8 Q10): what each salesperson earns
 * on a sale. A line's seller is its `soldBy`, else the order's
 * salesperson. The rate is the catalog item's own, else the category's
 * (`commission_category_rates`, this outlet), else the member's; a
 * percentage is of the line's **net taxable value** (after its line
 * discount and its share of the order discount, before tax: the value the
 * return path refunds, `orderLineValues`), a flat rate per unit. The
 * category read happens only when someone sold something.
 */
export async function resolveSalesCommissions(
  db: CategoryRatesDb,
  req: SalesCommissionRequest,
): Promise<CommissionEarning[]> {
  const { sales, orderItems } = req;
  if (!sales) return [];
  const sellerOf = (i: number) => sales.soldBy[i] ?? sales.salesStaffId;
  if (!orderItems.some((_, i) => sellerOf(i))) return [];
  const categoryRate = await categoryRates(db, req.businessId, orderItems);
  const values = orderLineValues(orderItems, req.pricing);
  const catalogById = new Map(req.catalogItems.map((item) => [item.id, item]));
  return calculateCommissions({
    staffRates: staffRatesOf(sales),
    lines: orderItems.map((item, index) => {
      const seller = sellerOf(index);
      return {
        menuItemId: item.menuItemId ?? null,
        orderLineId: item.id,
        name: item.name,
        amount: values.get(item.id)?.taxable ?? 0,
        quantity: item.quantity,
        staffId: seller ? (sales.members.get(seller)?.memberId ?? null) : null,
        serviceRate: catalogRate(catalogById.get(item.menuItemId)),
        categoryRate: item.categoryId
          ? (categoryRate.get(item.categoryId) ?? null)
          : null,
      };
    }),
  });
}

/**
 * Load the rates each line's commission depends on, and hand them to the
 * pure calculator.
 *
 * Returns nothing at all when no line names a staff member, which is every
 * order a restaurant will ever place — so the extra query is paid for only by
 * the businesses that use the feature.
 */
export async function resolveCommissions(
  prisma: PrismaService,
  req: PerformedCommissionRequest,
): Promise<CommissionEarning[]> {
  const { performedBy } = req;
  if (!performedBy?.some(Boolean)) return [];

  // Tenant-scoped, and it doubles as the check that these ids belong here:
  // an id from outside the business simply has no rate and earns nothing.
  const members = await prisma.businessUser.findMany({
    where: {
      businessId: req.businessId,
      id: { in: performedBy.filter((id): id is string => Boolean(id)) },
      // A removed member (kept for history, BE-TEAM-11) earns nothing new.
      status: { not: 'removed' },
    },
    select: { id: true, commissionType: true, commissionValue: true },
  });

  const staffRates: Record<string, CommissionRate | null> = {};
  for (const member of members) staffRates[member.id] = memberRate(member);

  // The query above is the tenant check, and this is where it bites. An id
  // from another business must be dropped rather than merely left rateless:
  // a per-service rate would otherwise still fire and attribute the earning
  // to it, and `staff_commissions.business_user_id` references
  // `business_users(id)` with no tenant component -- so Postgres would take
  // the row. Same hole `appointments.staff_id` has, closed the same way.
  const inTenant = new Set(members.map((member) => member.id));
  const catalogById = new Map(req.catalogItems.map((item) => [item.id, item]));

  return calculateCommissions({
    staffRates,
    lines: req.orderItems.map((item, index) => {
      const staffId = performedBy[index] ?? null;
      return {
        menuItemId: item.menuItemId ?? null,
        name: item.name,
        amount: item.totalPrice,
        quantity: item.quantity,
        staffId: staffId && inTenant.has(staffId) ? staffId : null,
        serviceRate: catalogRate(catalogById.get(item.menuItemId)),
      };
    }),
  });
}

function namesNobody(order: RepricedOrderRef, items: OrderItem[]): boolean {
  return !namesSalesperson(order) && !namesSalesperson({ items });
}

async function writeEarnings(
  tx: Tx,
  order: RepricedOrderRef,
  earnings: CommissionEarning[],
): Promise<void> {
  if (earnings.length === 0) return;
  await tx.staffCommission.createMany({
    data: earnings.map((earning) => ({
      businessId: order.businessId,
      businessUserId: earning.businessUserId,
      orderId: order.id,
      menuItemId: earning.menuItemId,
      ...(earning.orderLineId && { orderLineId: earning.orderLineId }),
      itemName: earning.itemName,
      basisAmount: earning.basisAmount,
      rateType: earning.rateType,
      rateValue: earning.rateValue,
      amount: earning.amount,
      currency: order.currency ?? 'INR',
      source: earning.source,
      earnedAt: order.createdAt ?? new Date(),
    })),
  });
}

/**
 * RX-20: keep a sale's commission in step with the order after a re-price
 * (a line cancelled, a quantity changed, a discount applied, a round
 * added, a merge or a split), in the same transaction. The salesperson
 * rows (`order_line_id` set, not a return's reversal) are replaced by what
 * the current lines earn now; a cancelled order (`cancelled`) earns
 * nothing. Only an order that names a salesperson pays for the reads, and
 * an order a return has already reversed is left alone (returns happen
 * only once the order is completed, when nothing re-prices it).
 */
export async function syncSalesCommissionsTx(
  tx: Tx,
  order: RepricedOrderRef,
  next: CommissionResync,
): Promise<void> {
  const items = (next.items ?? order.items ?? []) as OrderItem[];
  if (namesNobody(order, items)) return;
  const scope = {
    businessId: order.businessId,
    orderId: order.id,
    orderLineId: { not: null },
  };
  const reversed = await tx.staffCommission.count({
    where: { ...scope, salesReturnId: { not: null } },
  });
  if (reversed > 0) return;
  await tx.staffCommission.deleteMany({
    where: { ...scope, salesReturnId: null },
  });
  if (next.status === 'cancelled') return;
  const live = items.filter((i) => i.status !== 'cancelled');
  const sales = await resolveSalespeople(
    tx,
    order.businessId,
    { salesStaffId: order.salesStaffId ?? null, items: live },
    true,
  );
  const earnings = await resolveSalesCommissions(tx, {
    businessId: order.businessId,
    orderItems: live,
    pricing: next.pricing,
    catalogItems: [],
    sales,
  });
  await writeEarnings(tx, order, earnings);
}
