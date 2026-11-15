import { STANDARD_UNITS, checkGstin, type ReceiveVerdict } from '@ocopus/domain/browser';
import { m } from '@ocopus/i18n/messages';
import { poStatusWord, receiveReasonWord, verdictLabel as verdictWord } from './labels';
import type { BadgeTone } from '@ocopus/ui';
import { formatMoney, type PurchaseOrder, type PurchaseOrderLine } from '@ocopus/client-core';

/** Words for the purchasing screens (inventory-brief §5.7). Never colour alone. */

export const PO_STATUS_TONE: Record<string, BadgeTone> = {
  draft: 'neutral',
  pending_approval: 'warning',
  sent: 'info',
  partially_received: 'warning',
  received: 'success',
  cancelled: 'outline',
};

export const poStatusLabel = (s: string) => poStatusWord(s);

/**
 * Why a purchase order can't be edited (only a draft can; the API refuses the
 * rest with `PO_STATUS_CHANGED`), in its own status's words (UI-0: a PO waiting
 * for approval was told it "has been sent"). Null for a draft.
 */
export function poNoEditReason(po: { status: string; orderNumber: string | null }): string | null {
  const number = po.orderNumber ?? m.inv_purchase_order();
  switch (po.status) {
    case 'draft':
      return null;
    case 'pending_approval':
      return m.inv_po_pending_no_edit({ number });
    case 'cancelled':
      return m.inv_po_cancelled_no_edit({ number });
    case 'partially_received':
    case 'received':
      return m.inv_po_received_no_edit({ number });
    default:
      return m.inv_po_sent_no_edit({ number });
  }
}
export const receiveReasonLabel = (c: string) => receiveReasonWord(c);

/** List tabs (`?status=`): the API filter each maps to. `label()` translates. */
export const PO_TABS = [
  { id: 'open', label: m.inv_po_tab_open },
  { id: 'draft', label: m.inv_po_tab_drafts },
  { id: 'pending_approval', label: m.inv_po_status_pending_approval },
  { id: 'sent', label: m.inv_po_status_sent },
  { id: 'partially_received', label: m.inv_po_status_partially_received },
  { id: 'received', label: m.inv_po_status_received },
  { id: 'cancelled', label: m.inv_po_status_cancelled },
  { id: 'all', label: m.common_all },
] as const;
export type PoTab = (typeof PO_TABS)[number]['id'];

/** "2 of 3 lines received". */
export function receivedProgress(po: Pick<PurchaseOrder, 'lineCount' | 'closedLineCount'>) {
  return m.inv_po_lines_progress({ closed: po.closedLineCount, count: po.lineCount });
}

/** The state word of a PO line. */
export function lineState(l: PurchaseOrderLine): { label: string; tone: BadgeTone } {
  if (l.closedShort) return { label: m.inv_po_line_closed_short(), tone: 'warning' };
  if (l.closed) {
    const over = l.variancePct && !l.variancePct.startsWith('-') && l.closeReason;
    return over
      ? { label: m.inv_po_line_received_over(), tone: 'info' }
      : { label: m.inv_po_status_received(), tone: 'success' };
  }
  if (l.variancePct) return { label: m.inv_po_line_part_received(), tone: 'warning' };
  return { label: m.inv_po_line_open(), tone: 'neutral' };
}

/** A receive line's verdict, in words. */
export const verdictLabel = (v: ReceiveVerdict) => verdictWord(v);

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

/**
 * The order shows as "no GST: supplier has no GSTIN" (QA INV-2): on GST, no
 * head charged, and either some line carries a rate (the server only leaves
 * rated lines without heads for an unregistered supplier) or the supplier
 * has no valid GSTIN. The server's PDF uses the same rule
 * (`poTaxedAsUnregistered`); stored heads come first, so a GSTIN changed
 * after sending can't contradict the order's total.
 */
export function taxedAsUnregistered(po: {
  supplyType: string | null;
  cgstAmount?: string | null;
  sgstAmount?: string | null;
  igstAmount?: string | null;
  supplier?: { taxId?: string | null } | null;
  lines: ReadonlyArray<{ gstRate: string }>;
}): boolean {
  if (po.supplyType == null) return false;
  const heads = [po.cgstAmount, po.sgstAmount, po.igstAmount];
  if (heads.some((v) => v == null)) return false;
  if (!heads.every((v) => Number(v) === 0)) return false;
  return (
    po.lines.some((l) => Number(l.gstRate) > 0) ||
    (!!po.supplier && gstinMissing(po.supplier.taxId))
  );
}

/** A supplier's GSTIN is missing or fails its checksum (QA INV-2). */
export function gstinMissing(taxId: string | null | undefined): boolean {
  return !checkGstin(taxId ?? null).valid;
}

/**
 * CQ-21 (V-32): the order's money facts (total, received value). An order
 * total is a document figure, so it is shown once, to the paisa, as the
 * supplier will bill it: no compact "₹57,362" beside an exact "₹57,361.50".
 */
export function poMoneyFacts(
  d: PurchaseOrder,
  currency: string,
): { id: string; label: string; value: string; sub?: string | null }[] {
  const money = (v: string | null | undefined) => (v ? formatMoney(v, currency) : '—');
  const unregistered = taxedAsUnregistered(d);
  const out: { id: string; label: string; value: string; sub?: string | null }[] = [
    {
      id: 'total',
      label: m.inv_order_total(),
      value: money(d.totalAmount),
      sub:
        d.supplyType && !unregistered
          ? m.inv_u4_po_tax_sub({
              taxable: money(d.taxableAmount),
              kind: d.supplyType === 'inter' ? m.inv_po_inter_state() : m.inv_po_intra_state(),
            })
          : unregistered
            ? m.inv_po_no_gst_unregistered()
            : null,
    },
  ];
  if (d.receipts.length)
    out.push({ id: 'received', label: m.inv_received_value(), value: money(d.receivedValue) });
  return out;
}
