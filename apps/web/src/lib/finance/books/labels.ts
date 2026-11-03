import {
  formatDateKey,
  formatMoney,
  uiDateLocale,
  type BooksPreset,
  type LedgerAccount,
  type PeriodCloseCheck,
} from '@ocopus/client-core';
import type { AccountingDocType } from '@ocopus/domain/browser';
import { m } from '@ocopus/i18n/messages';

/**
 * Words for the books (RX-30), called at render time so they follow the UI
 * language. The chart's heads have stable codes (RX-28 `chart-of-accounts`):
 * template heads and the rate heads (`sales.gst.5`, `tax.output.cgst.2.5`)
 * are named here; an expense head keeps its category's own name, and any
 * code this map doesn't know shows the server's name.
 */

export type BooksTab =
  | 'day-book'
  | 'accounts'
  | 'trial-balance'
  | 'profit-and-loss'
  | 'balance-sheet'
  | 'opening'
  | 'close'
  | 'tally';

/** Where an entry's document opens (a sale's order, an expense), or null. */
export function documentHref(
  tenant: string,
  doc: { kind: string; id: string } | null | undefined,
): string | null {
  if (!doc) return null;
  if (doc.kind === 'order') return `${tenant}/orders/${encodeURIComponent(doc.id)}`;
  if (doc.kind === 'expense') return `${tenant}/expenses?expense=${encodeURIComponent(doc.id)}`;
  // RX-29 purchase and stock documents (a stock movement has no page).
  const id = encodeURIComponent(doc.id);
  switch (doc.kind) {
    case 'goods_receipt':
      return `${tenant}/inventory/goods-received/${id}`;
    case 'purchase_bill':
      return `${tenant}/inventory/bills/${id}`;
    case 'debit_note':
      return `${tenant}/inventory/purchase-returns/${id}`;
    case 'vendor_payment':
      return `${tenant}/inventory/payables/payments`;
    case 'supplier_opening':
      return `${tenant}/inventory/payables/${id}`;
    case 'transfer':
      return `${tenant}/inventory/transfers/${id}`;
    case 'stock_count':
      return `${tenant}/inventory/counts/${id}`;
    // RX-45: the opening balances (one per business).
    case 'opening':
      return `${tenant}/books/opening`;
  }
  return null;
}

const TEMPLATE: Record<string, () => string> = {
  cash: m.finance_books_acct_cash,
  bank: m.finance_books_acct_bank,
  card_clearing: m.finance_books_acct_card_clearing,
  upi_clearing: m.finance_books_acct_upi_clearing,
  wallet_clearing: m.finance_books_acct_wallet_clearing,
  gateway_clearing: m.finance_books_acct_gateway_clearing,
  other_clearing: m.finance_books_acct_other_clearing,
  aggregator_receivable: m.finance_books_acct_aggregator_receivable,
  debtors: m.finance_books_acct_debtors,
  creditors: m.finance_books_acct_creditors,
  inventory: m.finance_books_acct_inventory,
  stock_in_transit: m.finance_books_acct_stock_in_transit,
  stock_revaluation_pending: m.finance_books_acct_stock_revaluation_pending,
  'tax.input': m.finance_books_acct_tax_input,
  return_credit_liability: m.finance_books_acct_return_credit,
  // RX-48: stored value.
  wallet_liability: m.finance_books_acct_wallet_liability,
  gift_voucher_liability: m.finance_books_acct_gift_voucher_liability,
  voucher_breakage: m.finance_books_acct_voucher_breakage,
  tips_payable: m.finance_books_acct_tips_payable,
  expenses_payable: m.finance_books_acct_expenses_payable,
  delivery_charges: m.finance_books_acct_delivery_charges,
  cogs: m.finance_books_acct_cogs,
  discount_allowed: m.finance_books_acct_discount_allowed,
  round_off: m.finance_books_acct_round_off,
  'expense.uncategorised': m.finance_books_acct_expense_uncategorised,
  sales: m.finance_books_acct_sales,
  sales_returns: m.finance_books_acct_sales_returns,
  'sales.ecom_9_5': m.finance_books_acct_sales_ecom,
  'sales_returns.ecom_9_5': m.finance_books_acct_sales_returns_ecom,
  // RX-29: purchases and stock.
  grni: m.finance_books_acct_grni,
  purchase_price_variance: m.finance_books_acct_purchase_price_variance,
  'purchases.non_stock': m.finance_books_acct_purchases_non_stock,
  gst_not_claimable: m.finance_books_acct_gst_not_claimable,
  'stock_adj.wastage': m.finance_books_acct_stock_adj_wastage,
  'stock_adj.shrinkage': m.finance_books_acct_stock_adj_shrinkage,
  'stock_adj.correction': m.finance_books_acct_stock_adj_correction,
  'stock_adj.unsourced': m.finance_books_acct_stock_adj_unsourced,
  production_variance: m.finance_books_acct_production_variance,
  transit_loss: m.finance_books_acct_transit_loss,
  'sales.branch_transfer': m.finance_books_acct_sales_branch_transfer,
  'sales_returns.branch_transfer': m.finance_books_acct_sales_returns_branch_transfer,
  branch_transfer_margin: m.finance_books_acct_branch_transfer_margin,
  opening_balance: m.finance_books_acct_opening_balance,
  // RX-45: owner's equity.
  capital: m.finance_books_acct_capital,
  retained_earnings: m.finance_books_acct_retained_earnings,
};

const RATE = /^\d+(\.\d+)?$/;

/** The account's name in the UI language (`Sales @ 5%`, `Output CGST @ 2.5%`). */
export function accountLabel(a: Pick<LedgerAccount, 'code' | 'name'>): string {
  const fixed = TEMPLATE[a.code];
  if (fixed) return fixed();
  const parts = a.code.split('.');
  if (parts[0] === 'sales' && parts[1] === 'gst' && RATE.test(parts.slice(2).join('.'))) {
    return m.finance_books_acct_sales_at({ rate: parts.slice(2).join('.') });
  }
  if (parts[0] === 'sales_returns' && parts[1] === 'gst') {
    const rate = parts.slice(2).join('.');
    if (RATE.test(rate)) return m.finance_books_acct_sales_returns_at({ rate });
  }
  if (parts[0] === 'tax' && (parts[1] === 'output' || parts[1] === 'input') && parts[2]) {
    const tax = parts[2].toUpperCase();
    const rate = parts.slice(3).join('.');
    if (parts[1] === 'output') {
      return RATE.test(rate)
        ? m.finance_books_acct_output_tax_at({ tax, rate })
        : m.finance_books_acct_output_tax({ tax });
    }
    return RATE.test(rate)
      ? m.finance_books_acct_input_tax_at({ tax, rate })
      : m.finance_books_acct_input_tax({ tax });
  }
  return a.name;
}

export type AccountType = 'asset' | 'liability' | 'equity' | 'income' | 'expense';
export const ACCOUNT_TYPES: readonly AccountType[] = [
  'asset',
  'liability',
  'equity',
  'income',
  'expense',
];

export function accountTypeLabel(type: string): string {
  switch (type) {
    case 'asset':
      return m.finance_books_type_asset();
    case 'liability':
      return m.finance_books_type_liability();
    case 'equity':
      return m.finance_books_type_equity();
    case 'income':
      return m.finance_books_type_income();
    case 'expense':
      return m.finance_books_type_expense();
    default:
      return type;
  }
}

const GROUPS: Record<string, () => string> = {
  cash: m.finance_books_group_cash,
  bank: m.finance_books_group_bank,
  current_assets: m.finance_books_group_current_assets,
  sundry_debtors: m.finance_books_group_sundry_debtors,
  sundry_creditors: m.finance_books_group_sundry_creditors,
  stock_in_hand: m.finance_books_group_stock_in_hand,
  duties_taxes: m.finance_books_group_duties_taxes,
  current_liabilities: m.finance_books_group_current_liabilities,
  sales: m.finance_books_group_sales,
  direct_incomes: m.finance_books_group_direct_incomes,
  direct_expenses: m.finance_books_group_direct_expenses,
  indirect_expenses: m.finance_books_group_indirect_expenses,
  purchase: m.finance_books_group_purchase,
  suspense: m.finance_books_group_suspense,
  branch_divisions: m.finance_books_group_branch_divisions,
  capital: m.finance_books_group_capital,
  // RX-45: the balance sheet's equity groups.
  reserves_surplus: m.finance_books_group_reserves_surplus,
  profit_and_loss: m.finance_books_group_profit_and_loss,
};

export const groupLabel = (group: string) => GROUPS[group]?.() ?? group;

const DOC_TYPES: Record<AccountingDocType, () => string> = {
  sales_invoice: m.finance_books_doc_sales_invoice,
  sales_payment: m.finance_books_doc_sales_payment,
  credit_note: m.finance_books_doc_credit_note,
  refund: m.finance_books_doc_refund,
  return_credit: m.finance_books_doc_return_credit,
  customer_receipt: m.finance_books_doc_customer_receipt,
  expense: m.finance_books_doc_expense,
  purchase_bill: m.finance_books_doc_purchase_bill,
  debit_note: m.finance_books_doc_debit_note,
  vendor_payment: m.finance_books_doc_vendor_payment,
  transfer_challan: m.finance_books_doc_transfer_challan,
  transfer_invoice: m.finance_books_doc_transfer_invoice,
  stock_adjustment: m.finance_books_doc_stock_adjustment,
  goods_receipt: m.finance_books_doc_goods_receipt,
  stock_movement: m.finance_books_doc_stock_movement,
  supplier_opening: m.finance_books_doc_supplier_opening,
  wallet_entry: m.finance_books_doc_wallet_entry,
  gift_voucher: m.finance_books_doc_gift_voucher,
  opening_balance: m.finance_books_doc_opening_balance,
};

export function docTypeLabel(type: string): string {
  return (DOC_TYPES as Record<string, () => string>)[type]?.() ?? type;
}

/** The document types the day book filter offers: the ones the projector posts today. */
export const DAY_BOOK_DOC_TYPES: readonly AccountingDocType[] = [
  'sales_invoice',
  'sales_payment',
  'refund',
  'return_credit',
  'expense',
  // RX-29: purchases and stock.
  'goods_receipt',
  'purchase_bill',
  'debit_note',
  'vendor_payment',
  'supplier_opening',
  'opening_balance',
  'transfer_challan',
  'transfer_invoice',
  'stock_adjustment',
  'stock_movement',
  // RX-48: store credit top-ups and gift vouchers.
  'wallet_entry',
  'gift_voucher',
];

export function presetLabel(p: BooksPreset): string {
  switch (p) {
    case 'this_month':
      return m.finance_books_preset_this_month();
    case 'last_month':
      return m.finance_books_preset_last_month();
    case 'fy_to_date':
      return m.finance_books_preset_fy_to_date();
    case 'last_fy':
      return m.finance_books_preset_last_fy();
  }
}

// ── RX-45: balance sheet, opening balances, month close ──────────────────

export function bsSectionLabel(section: string): string {
  switch (section) {
    case 'assets':
      return m.finance_books_bs_assets();
    case 'liabilities':
      return m.finance_books_bs_liabilities();
    case 'equity':
      return m.finance_books_bs_equity();
    default:
      return section;
  }
}

/** A computed balance sheet line (the two profit lines, HQ's branch row). */
export function bsLineLabel(kind: string): string {
  switch (kind) {
    case 'current_year_profit':
      return m.finance_books_bs_current_year_profit();
    case 'profit_brought_forward':
      return m.finance_books_bs_profit_brought_forward();
    case 'inter_branch':
      return m.hq_bs_branch_row();
    default:
      return kind;
  }
}

export function balanceCheckLabel(key: string): string {
  switch (key) {
    case 'stock':
      return m.finance_books_bs_check_stock();
    case 'debtors':
      return m.finance_books_bs_check_debtors();
    case 'creditors':
      return m.finance_books_bs_check_creditors();
    default:
      return key;
  }
}

export function closeCheckLabel(key: string): string {
  switch (key) {
    case 'outbox':
      return m.finance_books_close_check_outbox();
    case 'rebuild':
      return m.finance_books_close_check_rebuild();
    case 'gst_returns':
      return m.finance_books_close_check_gst();
    default:
      return key;
  }
}

/** "September 2026" for a `YYYY-MM` key, in the UI language. */
export function closeMonthLabel(key: string): string {
  return new Intl.DateTimeFormat(uiDateLocale(), {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${key}-01T00:00:00Z`));
}

/**
 * The failing "books rebuilt and checked" row, in words (UI-0): which way
 * and by how much Stock in hand is off on the last day, how many entries no
 * longer match their documents, which currencies don't balance, and what to
 * do. Never the raw figures.
 */
export function closeRebuildLines(
  check: Pick<PeriodCloseCheck, 'count' | 'stockDifference' | 'unbalanced'>,
  ctx: { currency: string; through: string; month: string },
): string[] {
  const lines: string[] = [];
  const diff = Number(check.stockDifference ?? 0);
  if (Number.isFinite(diff) && diff !== 0) {
    const words = {
      amount: ctx.currency
        ? formatMoney(Math.abs(diff).toFixed(2), ctx.currency)
        : Math.abs(diff).toFixed(2),
      date: formatDateKey(ctx.through),
    };
    lines.push(
      diff < 0 ? m.finance_books_close_stock_less(words) : m.finance_books_close_stock_more(words),
      m.finance_books_close_stock_why(),
    );
  }
  if (check.count > 0) lines.push(m.finance_books_close_entries_differ({ count: check.count }));
  const unbalanced = check.unbalanced ?? [];
  if (unbalanced.length) {
    lines.push(m.finance_books_close_unbalanced({ currencies: unbalanced.join(', ') }));
  }
  lines.push(m.finance_books_close_rebuild_action({ month: closeMonthLabel(ctx.month) }));
  return lines;
}

/** `2026-09:gstr1` → "GSTR-1 for September 2026". */
export function closeGstReturnLabel(key: string): string {
  const [month = '', kind = ''] = key.split(':');
  const name = kind === 'gstr1' ? 'GSTR-1' : kind === 'gstr3b' ? 'GSTR-3B' : kind;
  return /^\d{4}-\d{2}$/.test(month) && name
    ? m.finance_books_close_gst_return({ name, month: closeMonthLabel(month) })
    : key;
}

/**
 * UI-4c copy pass: a journal entry's narration without the internal payment
 * reference ("Receipt PAY-MVR7M7UO-8F3CEBC1 for ANDH2627/000034" reads
 * "Receipt for ANDH2627/000034"). The stored narration is unchanged (Tally
 * and the CSV keep it); invoice and credit-note numbers stay, they are
 * the business's own series.
 */
export function narrationText(narration: string): string {
  return narration
    .replace(/\s*\b(?:PAY|ORD|RFD|REF)-[A-Z0-9]{6,}-[A-Z0-9]{6,}\b/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}
