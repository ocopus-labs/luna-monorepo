import {
  buildOrderItems,
  localKot,
  provisionalBillData,
  unsentKitchenLineIds,
  type PolicyClient,
  type PosCart,
  type PosKot,
  type PosMenu,
} from '@ocopus/client-core';
import type { LocalOrder } from '@ocopus/domain/browser';
import { captureLines, offlineOutbox } from '$lib/offline/outbox.svelte';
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

/** A dine-in/takeaway order from the cart, then its KOT (§2.2). */
export async function captureOrderFromCart(
  cart: PosCart,
  menu: PosMenu,
  table: { id: string; number: string } | null,
): Promise<LocalOrder> {
  const items = captureLines(buildOrderItems(cart, menu));
  const d = cart.discount;
  const result = await offlineOutbox.capture({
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
      ...(cart.priority && cart.priority !== 'normal' ? { priority: cart.priority } : {}),
    },
  });
  if (!result.order) throw new Error('The order could not be saved on this device.');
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
  if (!result.order) throw new Error('The round could not be saved on this device.');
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
): Promise<PrintOutcome & { printed: boolean }> {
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
  const out = await printKotOnDevice(kot, ctx);
  return { fallback: out.fallback, problem: out.problem, printed: true };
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
  });
  return (await till.printBill(data)) !== null;
}

/** Whether a discount fits this person's offline caps (§2.2: ≤ 20 % for STAFF). */
export function discountWithinCaps(
  discount: { type: 'percentage' | 'fixed'; value: number } | null,
  subtotal: number,
  caps: { discountPct: number; discountMaxAmount: number },
): boolean {
  if (!discount || discount.value <= 0) return true;
  const pct =
    discount.type === 'percentage'
      ? discount.value
      : subtotal > 0
        ? (discount.value / subtotal) * 100
        : 100;
  const amount =
    discount.type === 'percentage' ? (subtotal * discount.value) / 100 : discount.value;
  if (pct <= Math.min(20, caps.discountPct) + 1e-9) return true;
  return pct <= caps.discountPct + 1e-9 && amount <= caps.discountMaxAmount + 1e-9;
}
