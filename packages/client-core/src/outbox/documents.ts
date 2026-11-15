import type { ReceiptData } from '@ocopus/print';
import {
  inclusiveTaxSummary,
  latestKotRound,
  lineVeg,
  tillTrackingToken,
  type LocalOrder,
  type LocalOrderItem,
} from '@ocopus/domain/browser';
import { orderOptionNames, orderOptionPicks, orderRemovals } from '../pos/model';
import type { PosKot } from '../pos/documents';

/**
 * Documents a till prints from its own projection while offline (OFF-04,
 * offline-write-brief §7.1, §7.3, §4.5): the kitchen ticket with the device
 * reference and call label, the VOID slip, and the provisional bill ("not a
 * tax invoice", never an invoice number). Every figure is the device's
 * estimate from the shared pricing; the server's numbers replace them at
 * sync. Nothing here carries customer data: offline orders can't have one.
 */

const active = (i: LocalOrderItem) => i.status !== 'cancelled';
/** A line the kitchen makes (not a ready-to-serve water bottle). */
export const isKitchenItem = (i: LocalOrderItem) => active(i) && i.readyToServe !== true;

/** Kitchen lines the kitchen hasn't had a ticket for yet (§3.2 `order.kot`). */
export function unsentKitchenLineIds(order: Pick<LocalOrder, 'items'>): string[] {
  return order.items.filter((i) => isKitchenItem(i) && !i.kotPrintedAt).map((i) => i.id);
}

/** Lines the kitchen already knows about (a void of one needs a VOID slip, §4.5). */
export function kitchenKnows(item: LocalOrderItem): boolean {
  return !!item.kotPrintedAt || (item.status !== 'pending' && item.status !== 'cancelled');
}

/**
 * What the order is called on screens and tickets: server number, else the
 * device's. A device without a code (OFF-04b: an owner's or manager's own
 * device) has no local reference; its offline orders are called by the end
 * of their id (`#7F3A`) until the server numbers them.
 */
export function localOrderLabel(
  order: Pick<LocalOrder, 'orderNumber' | 'dailyNumber' | 'callLabel' | 'localRef'> &
    Partial<Pick<LocalOrder, 'id'>>,
): string {
  if (order.callLabel) return order.callLabel;
  if (order.dailyNumber != null) return String(order.dailyNumber);
  if (order.orderNumber) return order.orderNumber.split('-').pop() ?? order.orderNumber;
  if (order.localRef) return order.localRef;
  const tail = order.id
    ?.replace(/[^0-9a-z]/gi, '')
    .slice(-4)
    .toUpperCase();
  return tail ? `#${tail}` : '—';
}

export interface LocalKotOptions {
  /** Lines on this ticket (default: kitchen lines not yet sent). */
  readonly lineIds?: readonly string[];
  readonly reprint?: boolean;
  readonly kind?: 'kot' | 'void';
  readonly staffName?: string | null;
  /** ISO time printed on the ticket. */
  readonly printedAt: string;
  /** VOID slip: why (printed as the line note). */
  readonly voidReason?: string | null;
}

/**
 * CQ-2: new lines are the next round (as the reducer and the server stamp
 * them); a reprint shows the latest one.
 */
function localKotRound(order: LocalOrder, reprint: boolean): number {
  return Math.max(1, latestKotRound(order.items) + (reprint ? 0 : 1));
}

/** The KOT (or VOID slip) for an order the device holds; null with nothing to print. */
export function localKot(order: LocalOrder, opts: LocalKotOptions): PosKot | null {
  const wanted = opts.lineIds ? new Set(opts.lineIds.map((l) => l.toLowerCase())) : null;
  const lines = order.items.filter((i) =>
    wanted
      ? wanted.has(i.id.toLowerCase()) && (opts.kind === 'void' || active(i))
      : isKitchenItem(i) && !i.kotPrintedAt,
  );
  if (lines.length === 0) return null;
  return {
    orderNumber: order.localRef ?? order.orderNumber ?? order.id.slice(0, 8),
    dailyNumber: order.dailyNumber ?? null,
    orderType: order.orderType,
    appHeader: null,
    tableNumber: order.tableNumber ?? null,
    tableQrPin: null,
    staffName: opts.staffName ?? null,
    printedAt: opts.printedAt,
    isReprint: opts.reprint === true,
    round: localKotRound(order, opts.reprint === true),
    callLabel: order.callLabel ?? (order.dailyNumber == null ? order.localRef : null) ?? null,
    kind: opts.kind ?? 'kot',
    items: lines.map((i) => {
      const mods = (i.modifiers ?? {}) as Record<string, unknown>;
      const note =
        opts.kind === 'void'
          ? (opts.voidReason ?? null)
          : typeof mods.specialInstructions === 'string' && mods.specialInstructions
            ? mods.specialInstructions
            : null;
      return {
        name: i.name,
        quantity: i.quantity,
        ...vegOf(i),
        details: orderOptionNames(mods),
        note,
        categoryId: i.categoryId ?? null,
        picks: orderOptionPicks(mods),
        removals: orderRemovals(mods),
      };
    }),
  };
}

export interface ProvisionalBillOptions {
  readonly businessName: string;
  /** CQ-16: a food business's FSSAI number (on every bill, provisional too). */
  readonly fssai?: string | null;
  readonly staffName?: string | null;
  /** ISO time printed on the bill. */
  readonly printedAt: string;
  /** Reprinted after a change (§4.5). */
  readonly revised?: boolean;
  readonly fractionDigits?: number;
  /**
   * OFF-05a: where the guest finds the tax invoice, from
   * {@link tillTrackingUrl} (null without a public prefix or a token).
   */
  readonly trackingUrl?: string | null;
}

/**
 * OFF-05a: the tracking link of a till order taken offline: the pricing
 * kit's public prefix (`https://…/order/track/`, https only: never a local
 * origin on paper) + `tillTrackingToken(businessId, order.trackingToken)`,
 * the value the server stores at sync. Null when either is missing.
 */
export async function tillTrackingUrl(
  businessId: string,
  order: Pick<LocalOrder, 'trackingToken'>,
  trackingBase: string | null | undefined,
): Promise<string | null> {
  const base = trackingBase && /^https:\/\/[^\s]+\/$/.test(trackingBase) ? trackingBase : null;
  if (!base || !order.trackingToken) return null;
  return `${base}${await tillTrackingToken(businessId, order.trackingToken)}`;
}

/**
 * OFF-05a (offline-write-brief §7.4): the line under a provisional bill's
 * totals. "Not a tax invoice. Your tax invoice will be available at <tracking
 * URL> or at the counter."
 */
export function provisionalBillNote(trackingUrl?: string | null): string {
  return trackingUrl
    ? `Not a tax invoice. Your tax invoice will be available at ${trackingUrl} or at the counter.`
    : 'Not a tax invoice. Your tax invoice will be available at the counter.';
}

/** CQ-16: a food business's FSSAI number, on the provisional bill too. */
function fssaiOf(opts: ProvisionalBillOptions): { fssai?: string } {
  return opts.fssai ? { fssai: opts.fssai } : {};
}

export function provisionalBillData(order: LocalOrder, opts: ProvisionalBillOptions): ReceiptData {
  const p = order.pricing;
  const items = order.items.filter(active);
  const taxLines = Object.entries(p.taxBreakdown?.componentTotals ?? {})
    .filter(([, amount]) => amount > 0)
    .map(([name, amount]) => ({ name, amount }));
  if (taxLines.length === 0 && p.taxAmount > 0) {
    taxLines.push({ name: `Tax (${p.taxRate}%)`, amount: p.taxAmount });
  }
  const charges = p.serviceCharge > 0 ? [{ label: 'Service charge', amount: p.serviceCharge }] : [];
  const discounts =
    p.discountAmount > 0
      ? [
          {
            label:
              p.discountType === 'percentage' && typeof p.discountValue === 'number'
                ? `Discount (${p.discountValue}%)`
                : 'Discount',
            amount: p.discountAmount,
          },
        ]
      : [];
  const reference = order.localRef ?? order.orderNumber ?? order.id.slice(0, 8);
  return {
    businessName: opts.businessName,
    ...fssaiOf(opts),
    receiptNumber: reference,
    ...(order.tableNumber && { tableName: order.tableNumber }),
    ...(opts.staffName && { captainName: opts.staffName }),
    items: items.map((i) => {
      // The bill's body is English (i18n decision D1), whatever the screen says.
      const details = orderOptionNames(i.modifiers ?? {}, 'en');
      return {
        name: i.name,
        quantity: i.quantity,
        price: Math.round((i.totalPrice / Math.max(1, i.quantity)) * 100) / 100,
        lineTotal: i.totalPrice,
        ...(details.length > 0 && { modifiers: details.join(', ') }),
        ...(i.lineDiscount && i.lineDiscount.amount > 0 && { lineDiscount: i.lineDiscount.amount }),
        // RX-21: the scheme on the line (the subtotal is net of it).
        ...(i.promotions?.length && {
          promotion: {
            name: i.promotions.find((x) => x.id === i.promotionId)?.name ?? i.promotions[0]!.name,
            amount: Math.round(i.promotions.reduce((sum, x) => sum + x.amount, 0) * 100) / 100,
          },
        }),
      };
    }),
    subtotal: p.subtotal,
    charges,
    taxBreakdown: taxLines,
    // TAX-2: GST inside the prices prints under the total.
    ...(() => {
      const incl = inclusiveTaxSummary(p);
      return incl
        ? { taxInclusive: { taxableValue: incl.taxableValue, taxAdded: incl.taxAdded } }
        : {};
    })(),
    discounts,
    total: p.total,
    paymentMethod: order.amountPaid > 0 ? 'Cash' : 'unpaid',
    amountPaid: order.amountPaid,
    ...(order.balanceDue > 0 && { balanceDue: order.balanceDue }),
    timestamp: opts.printedAt,
    fractionDigits: opts.fractionDigits ?? 2,
    provisional: {
      reference,
      note: provisionalBillNote(opts.trackingUrl),
      ...(opts.revised && { revised: true }),
    },
  };
}

/** CQ-20: `{ veg }` for a marked line, else nothing (the KOT line stays as it was). */
function vegOf(line: object): { veg?: boolean } {
  const veg = lineVeg(line);
  return veg === null ? {} : { veg };
}
