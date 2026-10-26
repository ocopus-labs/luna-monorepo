import {
  PURCHASE_RETURN_REASONS,
  type PurchaseReturnKind,
  type PurchaseReturnReason,
} from '@ocopus/domain/browser';
import { m } from '@ocopus/i18n/messages';

/**
 * Words for the purchase return / debit note screens (RX-06). The server
 * decides every amount, the tax heads and the ITC reversal.
 */

const REASON: Record<PurchaseReturnReason, () => string> = {
  damaged: m.inv_ret_reason_damaged,
  defective: m.inv_ret_reason_defective,
  wrong_item: m.inv_ret_reason_wrong_item,
  excess: m.inv_ret_reason_excess,
  quality: m.inv_ret_reason_quality,
  expired: m.inv_ret_reason_expired,
  other: m.inv_ret_reason_other,
};

export function returnReasonLabel(r: string): string {
  return (REASON as Record<string, () => string>)[r]?.() ?? r;
}

export function returnReasonOptions(): Array<{ value: string; label: string }> {
  return PURCHASE_RETURN_REASONS.map((r) => ({ value: r, label: REASON[r]() }));
}

export function returnKindLabel(k: PurchaseReturnKind): string {
  return k === 'bill' ? m.inv_ret_kind_bill() : m.inv_ret_kind_stock();
}

export const RETURN_KIND_OPTIONS = [
  { id: '', label: () => m.inv_ret_kind_all() },
  { id: 'bill', label: () => m.inv_ret_kind_bill() },
  { id: 'stock', label: () => m.inv_ret_kind_stock() },
] as const;

/** Σ of money strings to the paisa, for display only (the server's totals are the truth). */
export function sumMoney(...v: Array<string | null | undefined>): string {
  return (v.reduce((s, x) => s + Math.round(Number(x ?? 0) * 100), 0) / 100).toFixed(2);
}
