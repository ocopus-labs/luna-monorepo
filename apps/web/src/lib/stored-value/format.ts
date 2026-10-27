import { formatDate } from '@ocopus/client-core';
import { m } from '@ocopus/i18n/messages';

/**
 * RX-48: words for store credit and gift vouchers. A voucher's `expiresAt`
 * is the instant it stops working (the start of the day after its last
 * day), so "valid until" shows the day before that instant.
 */
export function voucherValidUntil(expiresAt: string | Date, timeZone?: string): string {
  const t = new Date(expiresAt).getTime() - 1;
  return formatDate(new Date(t), timeZone ? { timeZone } : {});
}

/** `VOUCHER_STATUSES` plus the derived `used` (active, nothing left). */
export function voucherStatusLabel(status: string): string {
  switch (status) {
    case 'active':
      return m.finance_sv_status_active();
    case 'used':
      return m.finance_sv_status_used();
    case 'expired':
      return m.finance_sv_status_expired();
    case 'voided':
      return m.finance_sv_status_voided();
    case 'replaced':
      return m.finance_sv_status_replaced();
    default:
      return status;
  }
}

export function voucherStatusTone(status: string): 'success' | 'neutral' | 'warning' {
  if (status === 'active') return 'success';
  if (status === 'expired') return 'warning';
  return 'neutral';
}

/** A wallet statement line's kind (`WALLET_ENTRY_KINDS`). */
export function walletEntryLabel(kind: string): string {
  switch (kind) {
    case 'top_up':
      return m.finance_sv_entry_top_up();
    case 'spend':
      return m.finance_sv_entry_spend();
    case 'refund':
      return m.finance_sv_entry_refund();
    case 'return_credit':
      return m.finance_sv_entry_return_credit();
    case 'slip_transfer':
      return m.finance_sv_entry_slip_transfer();
    case 'merge_in':
    case 'merge_out':
      return m.finance_sv_entry_merge();
    default:
      return kind;
  }
}

/** A voucher history line's kind (`VOUCHER_ENTRY_KINDS`). */
export function voucherEntryLabel(kind: string): string {
  switch (kind) {
    case 'issue':
      return m.finance_sv_ventry_issue();
    case 'redeem':
      return m.finance_sv_ventry_redeem();
    case 'refund':
      return m.finance_sv_ventry_refund();
    case 'void':
      return m.finance_sv_ventry_void();
    case 'expire':
      return m.finance_sv_ventry_expire();
    case 'replace_out':
      return m.finance_sv_ventry_replace_out();
    case 'replace_in':
      return m.finance_sv_ventry_replace_in();
    default:
      return kind;
  }
}

/** How stored value was paid for (`STORED_VALUE_FUNDING_METHODS`). */
export function fundingMethodLabel(method: string | null | undefined): string {
  switch (method) {
    case 'cash':
      return m.finance_sv_method_cash();
    case 'card':
      return m.finance_sv_method_card();
    case 'upi':
      return m.finance_sv_method_upi();
    default:
      return '—';
  }
}

export const FUNDING_METHODS = ['cash', 'card', 'upi'] as const;
