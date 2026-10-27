import { minorFromApi, type ReturnRefundMethod, type ReturnSettlement } from '@ocopus/client-core';
import { m } from '@ocopus/i18n/messages';
import { money } from '$lib/pos/money';

/**
 * Display helpers for returns (ORD-4/5). Every amount here is a figure the
 * server sent (a decimal number or string); nothing is computed beyond
 * formatting it in the bill's currency.
 */
export function apiMoney(v: number | string | null | undefined, currency: string): string {
  return money(minorFromApi(v ?? 0, currency), currency);
}

/** How a return was settled, in words. */
export function settlementLabel(s: string): string {
  if (s === 'exchange_credit') return m.orders_ret_settled_credit();
  if (s === 'mixed') return m.orders_ret_settled_mixed();
  // RX-48: all of it went to the customer's store credit.
  if (s === 'store_credit') return m.orders_ret_settled_store_credit();
  return m.orders_ret_settled_refund();
}

export function settlementTone(s: string): 'info' | 'warning' | 'neutral' {
  if (s === 'exchange_credit' || s === 'store_credit') return 'info';
  if (s === 'mixed') return 'warning';
  return 'neutral';
}

/** Where the money (or credit) went for one refund row of a return. */
export function refundMethodLabel(method: string): string {
  switch (method) {
    case 'cash':
      return m.orders_tender_cash();
    case 'card':
      return m.orders_tender_card();
    case 'upi':
      return m.pos_tender_upi();
    case 'exchange_credit':
    case 'return_credit':
      return m.orders_ret_method_credit();
    // RX-48: the customer's store credit, or back onto a gift voucher.
    case 'store_credit':
      return m.pos_tender_store_credit();
    case 'gift_voucher':
      return m.pos_tender_gift_voucher();
    case 'other':
      return m.orders_tender_other();
    default:
      return method;
  }
}

export const SETTLEMENT_FILTERS: readonly (ReturnSettlement | 'all')[] = [
  'all',
  'refund',
  'exchange_credit',
  'store_credit',
  'mixed',
];

export const REFUND_METHODS: readonly ReturnRefundMethod[] = [
  'original',
  'cash',
  'other',
  'exchange_credit',
  'store_credit',
];

/** A short, readable form of a credit id (the full id is what pays). */
export function shortCreditId(id: string): string {
  return id.replace(/-/g, '').slice(0, 8).toUpperCase();
}

/** A line's name with its variant ("Shirt · M / Blue"); the stored name usually carries it already. */
export function lineName(name: string, variantLabel?: string | null): string {
  if (!variantLabel || name.includes(variantLabel)) return name;
  return `${name} · ${variantLabel}`;
}
