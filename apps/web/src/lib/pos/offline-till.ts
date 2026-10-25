import { m } from '@ocopus/i18n/messages';
import {
  buildOrderItems,
  localKot,
  provisionalBillData,
  tillTrackingUrl,
  unsentKitchenLineIds,
  type CaptureSaleTender,
  type PolicyClient,
  type PosCart,
  type PosKot,
  type PosMenu,
} from '@ocopus/client-core';
import type { LocalOrder, OfflineApproval } from '@ocopus/domain/browser';
import { captureLines, offlineOutbox } from '$lib/offline/outbox.svelte';
import { printKotAtTill } from '$lib/hub/kot-policy';
import { devicePrinting } from '$lib/print/device-printing.svelte';
import { printKotOnDevice } from '$lib/print/till';

/**
 * The till's offline actions (OFF-04, offline-write-brief §2.2, §12): each
 * one is a command captured into the outbox (signed, durable, sent when the
 * server answers) plus what the till prints locally. KOTs always print at
 * the till while offline (default 19); the bill is provisional ("not a tax
 * invoice", no invoice number, §7.3).
 */

export interface TillContext {
  readonly client: PolicyClient;
  readonly businessId: string;
  readonly businessName: string;
  readonly timezone: string;
  readonly staffName: string | null;
}

export interface PrintOutcome {
  /** Lines nothing here could print: the page prints them with the browser. */
  readonly fallback: PosKot | null;
  readonly problem: string | null;
}

/** A dine-in/takeaway order (or a paid counter sale, ORD-3b) from the cart (§2.2). */
export async function captureOrderFromCart(
  cart: PosCart,
  menu: PosMenu,
  table: { id: string; number: string } | null,
  /**
   * OFF-07: a manager's device-PIN approval of the discount, and the amount
   * above 20 % it gives (counted against the grant's per-period limit).
   */
  discount: { approval?: OfflineApproval | null; aboveStaff?: number } = {},
  /** ORD-3b: a counter sale's tenders, captured with it (counter orders only). */
  settle?: { payments: CaptureSaleTender[] },
): Promise<LocalOrder> {
  const items = captureLines(buildOrderItems(cart, menu));
  const d = cart.discount;
  const result = await offlineOutbox.capture(
    {
      // RX-20: the approval may be for line discounts alone (no bill discount).
      ...(discount.approval ? { approval: discount.approval } : {}),
      kind: 'order.create',
      payload: {
        orderType: cart.orderType,
        ...(table ? { tableId: table.id, tableNumber: table.number } : {}),
        items,
        ...(d
          ? {
              discount: {
                type: d.type,
                value: Number(d.value),
                ...(d.reason ? { reason: d.reason } : {}),
              },
            }
          : {}),
        ...(cart.salesStaffId ? { salesStaffId: cart.salesStaffId } : {}),
        ...(cart.priority && cart.priority !== 'normal' ? { priority: cart.priority } : {}),
        ...(settle ? { settle } : {}),
      },
    },
    discount.aboveStaff ? { discountAboveStaff: discount.aboveStaff } : {},
  );
  if (!result.order) throw new Error(m.offline_till_order_not_saved());
  return result.order;
}

/** A later round on an order this device holds (its own, or saved before the outage). */
export async function captureRound(
  orderId: string,
  cart: PosCart,
  menu: PosMenu,
  orderPending: boolean,
): Promise<LocalOrder> {
  const items = captureLines(buildOrderItems(cart, menu));
  const result = await offlineOutbox.capture(
    { kind: 'order.addItems', payload: { orderId, items } },
    { orderPending },
  );
  if (!result.order) throw new Error(m.offline_till_round_not_saved());
  return result.order;
}

/**
 * Print the order's kitchen ticket at the till and record it (`order.kot`).
 * New kitchen lines only, unless `reprint` (then every kitchen line, marked
 * REPRINT, recorded as a reprint).
 */
export async function printOfflineKot(
  order: LocalOrder,
  ctx: TillContext,
  opts: { reprint?: boolean; orderPending?: boolean } = {},
): Promise<PrintOutcome & { printed: boolean; atTill?: boolean }> {
  const printedAt = new Date().toISOString();
  const lineIds = opts.reprint
    ? order.items
        .filter((i) => i.status !== 'cancelled' && i.readyToServe !== true)
        .map((i) => i.id)
    : unsentKitchenLineIds(order);
  const kot = localKot(order, {
    lineIds,
    reprint: opts.reprint === true,
    staffName: ctx.staffName,
    printedAt,
  });
  if (!kot) return { fallback: null, problem: null, printed: false };
  await offlineOutbox.capture(
    {
      kind: 'order.kot',
      payload: {
        orderId: order.id,
        ...(opts.reprint ? { reprint: true } : {}),
        printedAt,
        lineIds,
      },
    },
    { orderPending: opts.orderPending ?? true },
  );
  // LAN-02 (§10.7): the kitchen screens get it through the hub; this device
  // chose not to print too while the hub is healthy. A reprint always prints.
  if (!opts.reprint && !printKotAtTill()) {
    return { fallback: null, problem: null, printed: true, atTill: false };
  }
  const out = await printKotOnDevice(kot, ctx);
  return { fallback: out.fallback, problem: out.problem, printed: true, atTill: true };
}

/** The VOID slip for a line the kitchen already had (§4.5). */
export async function printVoidSlip(
  order: LocalOrder,
  lineId: string,
  reason: string,
  ctx: TillContext,
): Promise<PrintOutcome> {
  const kot = localKot(order, {
    lineIds: [lineId],
    kind: 'void',
    voidReason: reason,
    staffName: ctx.staffName,
    printedAt: new Date().toISOString(),
  });
  if (!kot) return { fallback: null, problem: null };
  const out = await printKotOnDevice(kot, ctx);
  return { fallback: out.fallback, problem: out.problem };
}

/** The provisional bill on the receipt printer; false = no receipt printer here. */
export async function printProvisionalBill(
  order: LocalOrder,
  ctx: TillContext,
  revised = false,
): Promise<boolean> {
  const till = await devicePrinting.till(ctx.timezone);
  if (!till) return false;
  const data = provisionalBillData(order, {
    businessName: ctx.businessName,
    staffName: ctx.staffName,
    printedAt: new Date().toISOString(),
    revised,
    // OFF-05a: where the guest finds the tax invoice once this syncs.
    trackingUrl: await tillTrackingUrl(ctx.businessId, order, offlineOutbox.trackingBase).catch(
      () => null,
    ),
  });
  return (await till.printBill(data)) !== null;
}

/** Offline discount caps (client-core, unit-tested there). */
export { discountWithinCaps } from '@ocopus/client-core';
