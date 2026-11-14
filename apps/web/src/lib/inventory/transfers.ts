import type {
  PriceTagSourceLine,
  StockElsewhereOutlet,
  StockTransfer,
  StockTransferLine,
  TransferBlockedPartner,
  TransferUnreadyLine,
} from '@ocopus/client-core';
import { formatQuantity, transferLineOutstanding } from '@ocopus/client-core';
import type { BadgeTone } from '@ocopus/ui';
import { m } from '@ocopus/i18n/messages';

/**
 * Screen helpers for stock transfers (RX-10): status labels and tones, the
 * next step each side may take, quantities without trailing zeros, the
 * timeline, and the lines for RX-14 price tags.
 */

export type TransferStatus = StockTransfer['status'];

export const TRANSFER_STATUS_FILTERS: readonly TransferStatus[] = [
  'requested',
  'approved',
  'in_transit',
  'partially_received',
  'received',
  'cancelled',
];

export function transferStatusLabel(status: string): string {
  switch (status) {
    case 'requested':
      return m.inv_tr_status_requested();
    case 'approved':
      return m.inv_tr_status_approved();
    case 'in_transit':
      return m.inv_tr_status_in_transit();
    case 'partially_received':
      return m.inv_tr_status_partially_received();
    case 'received':
      return m.inv_tr_status_received();
    case 'cancelled':
      return m.inv_tr_status_cancelled();
    default:
      return status;
  }
}

export function transferStatusTone(status: string): BadgeTone {
  switch (status) {
    case 'requested':
      return 'warning';
    case 'approved':
      return 'primary';
    case 'in_transit':
    case 'partially_received':
      return 'info';
    case 'received':
      return 'success';
    default:
      return 'neutral';
  }
}

/** "12", "1.5": a base-unit decimal string without trailing zeros. */
export function trimQty(v: string | number | null | undefined): string {
  if (v === null || v === undefined || v === '') return '0';
  const n = Number(v);
  if (!Number.isFinite(n)) return String(v);
  return String(Math.round(n * 1000) / 1000);
}

/**
 * "1,500 pc", "1.5 kg" from base units (client-core `formatQuantity`: en-IN
 * grouping; g/ml read as kg/L from 1,000 up). `trimQty` is for values
 * written back into inputs.
 */
export function qtyWithUnit(v: string | number | null | undefined, baseUnit: string): string {
  const display = baseUnit === 'g' ? 'kg' : baseUnit === 'ml' ? 'l' : null;
  return formatQuantity(v ?? 0, baseUnit, display);
}

/** The other end of the transfer, from this outlet's side. */
export function counterparty(t: StockTransfer): StockTransfer['from'] {
  return t.side === 'source' ? t.to : t.from;
}

/** What the acting outlet may do next (the API checks the same). */
export interface TransferActions {
  readonly approve: boolean;
  readonly dispatch: boolean;
  readonly cancel: boolean;
  readonly receive: boolean;
}

export function transferActions(t: StockTransfer, canManage: boolean): TransferActions {
  if (!canManage) return { approve: false, dispatch: false, cancel: false, receive: false };
  const source = t.side === 'source';
  return {
    approve: source && t.status === 'requested',
    dispatch: source && t.status === 'approved',
    cancel: t.status === 'requested' || t.status === 'approved',
    receive: !source && (t.status === 'in_transit' || t.status === 'partially_received'),
  };
}

/** Pieces in a transfer (Σ asked, Σ sent), for the list. */
export function transferTotals(lines: readonly StockTransferLine[]): {
  requested: number;
  sent: number;
  received: number;
} {
  const sum = (f: (l: StockTransferLine) => string | null) =>
    Math.round(lines.reduce((s, l) => s + Number(f(l) ?? 0), 0) * 1000) / 1000;
  return {
    requested: sum((l) => l.qtyRequested),
    sent: sum((l) => l.qtySent),
    received: sum((l) => l.qtyReceived),
  };
}

export interface TimelineStep {
  readonly id: string;
  readonly at: string;
  readonly text: string;
  readonly detail?: string | null;
  readonly emphasis?: boolean;
}

/** The transfer's history, newest first (the server's timestamps). */
export function transferTimeline(t: StockTransfer): TimelineStep[] {
  const steps: TimelineStep[] = [];
  steps.push({
    id: 'created',
    at: t.createdAt,
    text:
      t.createdBy === 'destination'
        ? m.inv_tr_tl_requested({ outlet: t.to.name })
        : m.inv_tr_tl_created({ outlet: t.from.name }),
    detail: t.note,
  });
  if (t.approvedAt && t.createdBy === 'destination') {
    steps.push({
      id: 'approved',
      at: t.approvedAt,
      text: m.inv_tr_tl_approved({ outlet: t.from.name }),
    });
  }
  if (t.dispatchedAt) {
    steps.push({
      id: 'dispatched',
      at: t.dispatchedAt,
      text: t.invoice
        ? m.inv_tr_tl_dispatched_invoice({ invoice: t.invoice.number })
        : t.challanNumber
          ? m.inv_tr_tl_dispatched_challan({ challan: t.challanNumber })
          : m.inv_tr_tl_dispatched(),
      emphasis: true,
    });
  }
  t.receipts.forEach((r, i) => {
    steps.push({
      id: `receipt-${r.id}`,
      at: r.receivedAt,
      text: r.closes
        ? m.inv_tr_tl_received_closed({ n: i + 1 })
        : m.inv_tr_tl_received_part({ n: i + 1 }),
      detail: [r.receivedByName, r.note].filter(Boolean).join(' · ') || null,
      emphasis: r.closes,
    });
  });
  if (t.cancelledAt) {
    steps.push({
      id: 'cancelled',
      at: t.cancelledAt,
      text: m.inv_tr_tl_cancelled(),
      detail: t.cancelReason,
    });
  }
  return steps.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
}

/** A closed line's discrepancy, for its row: short / excess / damaged, each only when non-zero. */
export function lineDiscrepancies(
  l: StockTransferLine,
): { kind: 'short' | 'excess' | 'damaged'; qty: string; value: string | null }[] {
  const out: { kind: 'short' | 'excess' | 'damaged'; qty: string; value: string | null }[] = [];
  if (Number(l.qtyShort) > 0) out.push({ kind: 'short', qty: l.qtyShort, value: l.valueShort });
  if (Number(l.qtyExcess) > 0) out.push({ kind: 'excess', qty: l.qtyExcess, value: l.valueExcess });
  if (Number(l.qtyDamaged) > 0)
    out.push({ kind: 'damaged', qty: l.qtyDamaged, value: l.valueDamaged });
  return out;
}

export function discrepancyLabel(kind: 'short' | 'excess' | 'damaged'): string {
  return kind === 'short'
    ? m.inv_tr_short()
    : kind === 'excess'
      ? m.inv_tr_excess()
      : m.inv_tr_damaged();
}

/**
 * RX-14 price tags for what arrived: one line per transfer line with its good
 * pieces (`qtyReceived` already excludes damaged, which never enters stock),
 * the shape `ReceivedTagsButton` takes.
 */
export function receivedLabelLines(t: StockTransfer): PriceTagSourceLine[] {
  return t.lines
    .filter((l) => Number(l.qtyReceived) > 0)
    .map((l) => ({
      catalogItemId: l.catalogItemId,
      variantId: l.variantId,
      qty: Number(l.qtyReceived),
    }));
}

/** Lines the destination can still receive into. */
export function openLines(t: StockTransfer): StockTransferLine[] {
  return t.lines.filter((l) => transferLineOutstanding(l) > 0);
}

/** "Warehouse" / "Store" for the outlet picker and popover. */
export function outletKindLabel(kind: string): string {
  return kind === 'warehouse' ? m.inv_tr_kind_warehouse() : m.inv_tr_kind_store();
}

/** Sorted for the popover: outlets that hold some first, then by name. */
export function sortElsewhere(outlets: readonly StockElsewhereOutlet[]): StockElsewhereOutlet[] {
  return [...outlets].sort((a, b) => {
    const qa = a.onHand === null ? -1 : Number(a.onHand);
    const qb = b.onHand === null ? -1 : Number(b.onHand);
    if (qa !== qb) return qb - qa;
    return a.name.localeCompare(b.name);
  });
}

/** CQ-24: why an outlet of the business can't move stock with this one yet (and its fix). */
export function blockedPartnerText(b: TransferBlockedPartner): string {
  switch (b.reason) {
    case 'needs_gstin':
      return b.fixHere ? m.inv_tr_blocked_needs_gstin_here() : m.inv_tr_blocked_needs_gstin_there();
    case 'needs_sale':
      return m.inv_tr_blocked_needs_sale();
    case 'inactive':
      return m.inv_tr_blocked_inactive();
    case 'uncovered':
      return m.inv_tr_blocked_uncovered();
    default:
      return m.inv_tr_blocked_feature_off();
  }
}

/** CQ-24: why a line has nowhere to land at the destination. */
export function unplaceableText(reason: TransferUnreadyLine['reason']): string {
  if (reason === 'unit_mismatch') return m.inv_tr_unplaceable_unit_mismatch();
  if (reason === 'not_tracked') return m.inv_tr_unplaceable_not_tracked();
  return m.inv_tr_unplaceable_missing();
}

/**
 * CQ-24: what the dispatch dialog starts each line at: what was asked, but
 * never more than the source holds (never below zero). The server decides.
 */
export function dispatchPrefill(line: Pick<StockTransferLine, 'qtyRequested' | 'onHand'>): string {
  const asked = Number(line.qtyRequested);
  if (line.onHand == null) return trimQty(asked);
  return trimQty(Math.max(0, Math.min(asked, Number(line.onHand))));
}

/** CQ-24: the `details.lines` of a 422 `TRANSFER_DEST_UNPLACEABLE`, read defensively. */
export function unplaceableLinesOf(details: unknown): TransferUnreadyLine[] {
  const lines = (details as { lines?: unknown } | null)?.lines;
  return Array.isArray(lines)
    ? lines.filter(
        (l): l is TransferUnreadyLine =>
          !!l && typeof l === 'object' && typeof (l as { lineId?: unknown }).lineId === 'string',
      )
    : [];
}
