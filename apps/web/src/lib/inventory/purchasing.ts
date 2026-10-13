import {
  PURCHASE_ORDER_STATUS_LABELS,
  RECEIVE_REASON_LABELS,
  STANDARD_UNITS,
  type ReceiveVerdict,
} from '@ocopus/domain/browser';
import type { BadgeTone } from '@ocopus/ui';
import type { PurchaseOrder, PurchaseOrderLine } from '@ocopus/client-core';

/** Words for the purchasing screens (inventory-brief §5.7). Never colour alone. */

export const PO_STATUS_TONE: Record<string, BadgeTone> = {
  draft: 'neutral',
  sent: 'info',
  partially_received: 'warning',
  received: 'success',
  cancelled: 'outline',
};

export const poStatusLabel = (s: string) => PURCHASE_ORDER_STATUS_LABELS[s] ?? s;
export const receiveReasonLabel = (c: string) => RECEIVE_REASON_LABELS[c] ?? c;

/** List tabs (`?status=`): the API filter each maps to. */
export const PO_TABS = [
  { id: 'open', label: 'Open' },
  { id: 'draft', label: 'Drafts' },
  { id: 'sent', label: 'Sent' },
  { id: 'partially_received', label: 'Partly received' },
  { id: 'received', label: 'Received' },
  { id: 'cancelled', label: 'Cancelled' },
  { id: 'all', label: 'All' },
] as const;
export type PoTab = (typeof PO_TABS)[number]['id'];

/** "2 of 3 lines received". */
export function receivedProgress(po: Pick<PurchaseOrder, 'lineCount' | 'closedLineCount'>) {
  return `${po.closedLineCount} of ${po.lineCount} line${po.lineCount === 1 ? '' : 's'}`;
}

/** The state word of a PO line. */
export function lineState(l: PurchaseOrderLine): { label: string; tone: BadgeTone } {
  if (l.closedShort) return { label: 'Closed short', tone: 'warning' };
  if (l.closed) {
    const over = l.variancePct && !l.variancePct.startsWith('-') && l.closeReason;
    return over ? { label: 'Received over', tone: 'info' } : { label: 'Received', tone: 'success' };
  }
  if (l.variancePct) return { label: 'Part received', tone: 'warning' };
  return { label: 'Open', tone: 'neutral' };
}

export const VERDICT_LABELS: Record<ReceiveVerdict, string> = {
  within: 'Within tolerance',
  short_open: 'Short · kept open',
  short_closed: 'Closed short',
  over: 'Over',
};

export const VERDICT_TONE: Record<ReceiveVerdict, BadgeTone> = {
  within: 'success',
  short_open: 'warning',
  short_closed: 'warning',
  over: 'info',
};

/** A server % ("-1.50") with a true minus and 1 dp: "−1.5 %". */
export function pctLabel(pct: string | null | undefined): string {
  if (pct == null) return '—';
  const neg = pct.startsWith('-');
  const abs = neg ? pct.slice(1) : pct;
  const [int = '0', frac = ''] = abs.split('.');
  const hundredths = Number(int) * 100 + Number((frac + '00').slice(0, 2));
  const tenths = Math.round(hundredths / 10);
  const body = `${Math.floor(tenths / 10)}.${tenths % 10}`;
  if (body === '0.0') return '0.0 %';
  return `${neg ? '−' : '+'}${body} %`;
}

/** "10.000" → "10", "9.850" → "9.85": a server decimal as typed. Display only. */
export function trimQty(v: string | null | undefined): string {
  if (v == null) return '—';
  return v.includes('.') ? v.replace(/0+$/, '').replace(/\.$/, '') : v;
}

/**
 * A server price ("950.0000") for a money field: trailing zeros past the
 * paisa dropped ("950.00"); a real sub-paisa price keeps its digits.
 */
export function priceInput(v: string | null | undefined): string {
  if (!v) return '';
  const [int, frac = ''] = v.split('.');
  const kept = frac.replace(/0+$/, '');
  return `${int}.${kept.padEnd(2, '0')}`;
}

/** Whether a typed price is the same as the server's. */
export const samePrice = (typed: string, server: string | null | undefined) =>
  priceInput(typed.includes('.') ? typed : `${typed}.00`) === priceInput(server);

/**
 * How a PO line's unit reads: a standard unit of the item's family by its
 * short label (kg, L, pc), a custom unit by its own name ("Bag", "Case").
 */
export function poUnit(l: { unit: string; baseUnit: string }): string {
  const std = STANDARD_UNITS[l.unit.toLowerCase()];
  return std && std.base === l.baseUnit && l.unit === l.unit.toLowerCase() ? std.label : l.unit;
}

/** Whether a line's unit is a pack whose base quantity is worth showing ("100 kg"). */
export function isPackUnit(l: { unit: string; baseUnit: string; displayUnit: string }): boolean {
  const std = STANDARD_UNITS[l.unit.toLowerCase()];
  return !std || std.base !== l.baseUnit || l.unit !== l.unit.toLowerCase();
}
