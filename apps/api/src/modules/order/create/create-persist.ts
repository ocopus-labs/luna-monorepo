// CH-6: the order row and its relational lines, first in the create
// transaction.
// Imported from its file, not the barrel: specs stub 'src/lib/common'.
import type { BusinessId, OrderId } from '@ocopus/domain';
import { assignDailyNumber } from 'src/lib/common/utils/daily-number.util';
import { sealContact } from 'src/lib/crypto';
import { appOrderFacts } from './app-facts';
import type {
  CreatedOrder,
  CreateOrderTxParams,
  Tx,
} from '../interfaces/order-create.interface';

/** OFF-03a: the device's ids and capture facts (sync path only). */
function offlineOrderFields(p: CreateOrderTxParams) {
  if (!p.offline) return {};
  const { fields } = p.offline;
  return {
    ...(fields.orderId && { id: fields.orderId }),
    clientCapturedAt: p.offline.capturedAt,
    offlineDeviceId: p.offline.deviceId,
    ...(fields.localRef && { offlineRef: fields.localRef }),
    ...(fields.callLabel && { callLabel: fields.callLabel }),
    // OFF-05a: where the guest finds the tax invoice after sync.
    ...(p.trackingToken && { trackingToken: p.trackingToken }),
  };
}

/**
 * Column defaults are `pos` / NULL, which is what every till order keeps.
 * Only a service-to-service caller sets these. AG-02: an app order. Paid to
 * the app as it is placed, so it is settled (and its supply dated, D10)
 * now; it never gets a tax invoice number (the operator invoices the
 * customer under 9(5)).
 */
const sourceFields = (p: CreateOrderTxParams) => ({
  ...(p.options?.orderSource && { orderSource: p.options.orderSource }),
  ...(p.options?.orderChannel && { orderChannel: p.options.orderChannel }),
  ...appOrderFacts(p.app),
});

/** Something to collect: a priced order that isn't paid to an app. */
const collectsPayment = (p: CreateOrderTxParams): boolean =>
  p.pricing.total > 0 && !p.app;

/**
 * A zero-total order (100% discount) has nothing to collect; D10: it is
 * settled, so invoiced, as it is placed.
 */
function settlementFields(p: CreateOrderTxParams) {
  const collects = collectsPayment(p);
  return {
    paymentStatus: collects ? 'pending' : 'paid',
    ...(collects ? {} : { invoicedAt: p.now }),
    balanceDue: p.app ? 0 : p.pricing.total,
  };
}

type DailyNumber = { dailyNumber: number; businessDay: string };

const identityFields = (p: CreateOrderTxParams, daily: DailyNumber) => ({
  orderNumber: p.orderNumber,
  dailyNumber: daily.dailyNumber,
  businessDay: daily.businessDay,
  businessId: p.businessId,
  currency: p.currency,
  idempotencyKey: p.idempotencyKey,
  idempotencyHash: p.idempotencyHash,
});

/** Whose order it is: the customer, the table, the staff, the seller. */
const peopleFields = ({ dto, ...p }: CreateOrderTxParams) => ({
  customerId: dto.customerId || null,
  tableId: dto.tableId || null,
  tableNumber: dto.tableNumber || null,
  staffId: p.staffId,
  staffName: p.staffName,
  ...(p.salesStaffId && { salesStaffId: p.salesStaffId }),
  orderType: dto.orderType,
});

const contentFields = (p: CreateOrderTxParams) => ({
  customerInfo: sealContact(p.dto.customerInfo, {
    untrusted: true,
  }) as object,
  items: p.orderItems as unknown as object[],
  pricing: p.pricing as unknown as object,
  discountsApplied: p.discountsApplied as unknown as object[],
});

const progressFields = (p: CreateOrderTxParams) => ({
  status: p.initialStatus ?? 'active',
  priority: p.dto.priority || 'normal',
  estimatedCompletionTime: p.estimatedCompletionTime,
  timestamps: p.timestamps as unknown as object,
  auditTrail: p.auditTrail as unknown as object[],
});

const orderRowOf = (p: CreateOrderTxParams, daily: DailyNumber) => ({
  ...offlineOrderFields(p),
  ...identityFields(p, daily),
  ...peopleFields(p),
  ...sourceFields(p),
  ...contentFields(p),
  ...settlementFields(p),
  ...progressFields(p),
});

/**
 * BE-ORD-11: the call number, inside the create transaction; then the
 * order. The table is the one read before the transaction (an include
 * would cost a read-back of the order and a table read inside it); like the
 * old include, it is the table as it was before this order seated it.
 */
export async function insertOrder(
  tx: Tx,
  p: CreateOrderTxParams,
): Promise<CreatedOrder> {
  const daily = await assignDailyNumber(tx, p.businessId, p.now, p.timezone);
  const inserted = await tx.order.create({ data: orderRowOf(p, daily) });
  return {
    ...inserted,
    table: inserted.tableId ? (p.table ?? null) : null,
  };
}

/** The JSON line fields the relational copy reads (older shapes included). */
interface ItemRowSource {
  menuItemId?: string;
  name: string;
  quantity?: number;
  basePrice?: number;
  price?: number;
  totalPrice?: number;
  categoryId?: string;
  modifiers?: unknown;
  notes?: string;
  status?: string;
}

// CH-6b: `??`, not `||`: a 0 is a real quantity or price, never "missing".
const unitPriceOf = (item: ItemRowSource) => item.basePrice ?? item.price ?? 0;

const quantityOf = (item: ItemRowSource) => item.quantity ?? 1;

const lineTotalOf = (item: ItemRowSource) =>
  item.totalPrice ?? unitPriceOf(item) * quantityOf(item);

type ItemRowRef = { orderId: OrderId; businessId: BusinessId };

const itemHeadFields = (item: ItemRowSource, ref: ItemRowRef) => ({
  orderId: ref.orderId,
  businessId: ref.businessId,
  menuItemId: item.menuItemId || null,
  name: item.name,
});

/**
 * The relational copy keeps the gross line (unit price, quantity, total).
 * CH-6b: `order_items_rel` has no discount or tax columns, so a line's
 * discount, schemes and tax live only in the order's `items` / `pricing`
 * JSON (adding them needs a migration).
 */
const itemPriceFields = (item: ItemRowSource) => ({
  quantity: quantityOf(item),
  unitPrice: unitPriceOf(item),
  totalPrice: lineTotalOf(item),
});

const itemTailFields = (item: ItemRowSource) => ({
  categoryId: item.categoryId || null,
  modifiers: (item.modifiers || null) as object,
  notes: item.notes || null,
  status: item.status || 'pending',
});

const itemRowOf = (item: ItemRowSource, ref: ItemRowRef) => ({
  ...itemHeadFields(item, ref),
  ...itemPriceFields(item),
  ...itemTailFields(item),
});

/** Dual-write: also create relational OrderItem rows. */
export async function writeItemRows(
  tx: Tx,
  p: CreateOrderTxParams,
  orderId: OrderId,
): Promise<void> {
  if (p.orderItems.length === 0) return;
  const ref = { orderId, businessId: p.businessId };
  await tx.orderItem.createMany({
    data: (p.orderItems as ItemRowSource[]).map((item) => itemRowOf(item, ref)),
  });
}
