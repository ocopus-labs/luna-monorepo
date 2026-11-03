/**
 * RX-28: the Indian chart of accounts every business's books start from
 * (retail-erp-plan §3 decision 1, §6 RX-28). Seeded lazily: the first time
 * the projector posts for a business it writes the whole template, then
 * adds the rate heads (Sales @ 5 %, Output CGST @ 2.5 %), expense
 * categories and other dynamic heads on first use.
 *
 * `code` is the stable key every posting uses and RX-32's Tally mapping
 * keys on; `name` is the English ledger name (Tally-style; the RX-30 screen
 * labels template heads from `code`); `group` is the Tally primary group the
 * head rolls up to. Codes match `ledger_accounts_code_check`
 * (`^[a-z0-9_.:-]{1,120}$`).
 */

export const LEDGER_ACCOUNT_TYPES = [
  'asset',
  'liability',
  'equity',
  'income',
  'expense',
] as const;
export type LedgerAccountType = (typeof LEDGER_ACCOUNT_TYPES)[number];

export interface AccountRef {
  code: string;
  name: string;
  type: LedgerAccountType;
  group: string;
}

const head = (
  code: string,
  name: string,
  type: LedgerAccountType,
  group: string,
): AccountRef => ({ code, name, type, group });

/** The static heads, in the order the chart lists them. */
export const CHART_TEMPLATE: readonly AccountRef[] = [
  // Money and clearing (current assets).
  head('cash', 'Cash in hand', 'asset', 'cash'),
  head('bank', 'Bank account', 'asset', 'bank'),
  head(
    'card_clearing',
    'Card settlements (clearing)',
    'asset',
    'current_assets',
  ),
  head('upi_clearing', 'UPI settlements (clearing)', 'asset', 'current_assets'),
  head(
    'wallet_clearing',
    'Wallet settlements (clearing)',
    'asset',
    'current_assets',
  ),
  head(
    'gateway_clearing',
    'Payment gateway settlements (clearing)',
    'asset',
    'current_assets',
  ),
  head(
    'other_clearing',
    'Other receipts (clearing)',
    'asset',
    'current_assets',
  ),
  head(
    'aggregator_receivable',
    'Delivery app receivable',
    'asset',
    'current_assets',
  ),
  // Parties (control accounts; the party sub-ledger is party_type/party_id).
  head('debtors', 'Sundry debtors', 'asset', 'sundry_debtors'),
  head('creditors', 'Sundry creditors', 'liability', 'sundry_creditors'),
  // Stock.
  head('inventory', 'Stock in hand', 'asset', 'stock_in_hand'),
  head('stock_in_transit', 'Stock in transit', 'asset', 'stock_in_hand'),
  // A bill's price difference on stock it revalues on a later day than its
  // invoice date: parked here from the invoice date to the posting day.
  head(
    'stock_revaluation_pending',
    'Stock revaluation pending (bills)',
    'asset',
    'current_assets',
  ),
  // Taxes.
  head('tax.input', 'Input GST', 'asset', 'duties_taxes'),
  // Liabilities.
  head(
    'return_credit_liability',
    'Return credit (customers)',
    'liability',
    'current_liabilities',
  ),
  head(
    'tips_payable',
    'Tips payable to staff',
    'liability',
    'current_liabilities',
  ),
  head(
    'expenses_payable',
    'Expenses payable',
    'liability',
    'current_liabilities',
  ),
  // Income.
  head('delivery_charges', 'Delivery charges', 'income', 'direct_incomes'),
  // Expenses.
  head('cogs', 'Cost of goods sold', 'expense', 'direct_expenses'),
  head('discount_allowed', 'Discount allowed', 'expense', 'indirect_expenses'),
  head('round_off', 'Round off', 'expense', 'indirect_expenses'),
  head(
    'expense.uncategorised',
    'Expenses (uncategorised)',
    'expense',
    'indirect_expenses',
  ),
  // ── RX-29: purchases and stock ──
  head(
    'grni',
    'Goods received, not invoiced',
    'liability',
    'current_liabilities',
  ),
  head(
    'purchase_price_variance',
    'Purchase price variance',
    'expense',
    'direct_expenses',
  ),
  head('purchases.non_stock', 'Purchases (not stocked)', 'expense', 'purchase'),
  head(
    'gst_not_claimable',
    'GST not claimable (blocked input tax)',
    'expense',
    'direct_expenses',
  ),
  head(
    'stock_adj.wastage',
    'Stock written off (waste, damage, expiry)',
    'expense',
    'direct_expenses',
  ),
  head(
    'stock_adj.shrinkage',
    'Stock shrinkage and surplus (counts, adjustments)',
    'expense',
    'direct_expenses',
  ),
  head(
    'stock_adj.correction',
    'Stock corrections (entry errors)',
    'expense',
    'direct_expenses',
  ),
  head(
    'stock_adj.unsourced',
    'Stock added without a purchase (to review)',
    'liability',
    'suspense',
  ),
  head(
    'production_variance',
    'Production cost variance',
    'expense',
    'direct_expenses',
  ),
  head('transit_loss', 'Stock transit loss', 'expense', 'direct_expenses'),
  head('sales.branch_transfer', 'Branch transfer sales', 'income', 'sales'),
  head(
    'sales_returns.branch_transfer',
    'Branch transfer credit notes',
    'income',
    'sales',
  ),
  head(
    'branch_transfer_margin',
    'Branch transfer price difference',
    'expense',
    'direct_expenses',
  ),
  head('opening_balance', 'Opening balance adjustment', 'equity', 'capital'),
  // ── RX-48: stored value (no GST at issue: CBIC Circular 243/37/2024-GST) ──
  head(
    'wallet_liability',
    'Customer wallets (store credit)',
    'liability',
    'current_liabilities',
  ),
  head(
    'gift_voucher_liability',
    'Gift vouchers outstanding',
    'liability',
    'current_liabilities',
  ),
  head(
    'voucher_breakage',
    'Unclaimed gift vouchers',
    'income',
    'indirect_incomes',
  ),
  // ── RX-45: owner's equity (the opening balances' balancing figure) ──
  head('capital', 'Capital account', 'equity', 'capital'),
  head(
    'retained_earnings',
    'Retained earnings (profit brought forward)',
    'equity',
    'reserves_surplus',
  ),
];

const TEMPLATE_BY_CODE = new Map(CHART_TEMPLATE.map((a) => [a.code, a]));

/** A template head by code (throws on a typo: a bug, never input). */
export function templateAccount(code: string): AccountRef {
  const a = TEMPLATE_BY_CODE.get(code);
  if (!a) throw new Error(`Not a template ledger head: ${code}`);
  return a;
}

/** A tax rate as it appears in a code and a name: `5`, `2.5`, `0.25`. */
export function rateKey(rate: unknown): string {
  const n = Number(rate);
  if (!Number.isFinite(n) || n < 0) return '0';
  return String(Math.round(n * 1000) / 1000);
}

/** A component name as it appears in a code (`CGST` → `cgst`). */
function componentKey(name: string): string {
  const k = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
  return k || 'tax';
}

const componentLabel = (name: string) => name.trim().toUpperCase() || 'TAX';

/**
 * Sales by rate: `sales.gst.5` "Sales @ 5%". `null` = no rate known (a flat
 * or untaxed order): `sales` "Sales".
 */
export function salesAccount(rate: unknown): AccountRef {
  if (rate === null || rate === undefined) {
    return head('sales', 'Sales', 'income', 'sales');
  }
  const r = rateKey(rate);
  return head(`sales.gst.${r}`, `Sales @ ${r}%`, 'income', 'sales');
}

/**
 * Sales under CGST s.9(5) (an app order where the e-commerce operator pays
 * the GST): no tax of ours, kept apart from Sales @ 0% so the books line up
 * with the GST return, which reports them separately (Table 14(b)).
 */
export function ecomSalesAccount(): AccountRef {
  return head(
    'sales.ecom_9_5',
    'Sales (s.9(5), GST paid by the operator)',
    'income',
    'sales',
  );
}

/** The returns head paired with a sales head (`sales.gst.5` → `sales_returns.gst.5`). */
export function salesReturnsAccount(sales: AccountRef): AccountRef {
  if (sales.code === 'sales') {
    return head('sales_returns', 'Sales returns', 'income', 'sales');
  }
  if (sales.code.startsWith('sales.')) {
    const rest = sales.code.slice('sales.'.length);
    if (rest === 'ecom_9_5') {
      return head(
        'sales_returns.ecom_9_5',
        'Sales returns (s.9(5))',
        'income',
        'sales',
      );
    }
    const r = rest.startsWith('gst.') ? rest.slice(4) : rest;
    return head(
      `sales_returns.${rest}`,
      `Sales returns @ ${r}%`,
      'income',
      'sales',
    );
  }
  // Any other income head (delivery charges) is reversed on itself.
  return sales;
}

/** Output tax per component and its own rate: `tax.output.cgst.2.5` "Output CGST @ 2.5%". */
export function outputTaxAccount(component: string, rate: unknown): AccountRef {
  const k = componentKey(component);
  const label = componentLabel(component);
  if (rate === null || rate === undefined) {
    return head(
      `tax.output.${k}`,
      `Output ${label}`,
      'liability',
      'duties_taxes',
    );
  }
  const r = rateKey(rate);
  return head(
    `tax.output.${k}.${r}`,
    `Output ${label} @ ${r}%`,
    'liability',
    'duties_taxes',
  );
}

/** Input tax per component and rate (RX-29 purchase bills): `tax.input.cgst.9`. */
export function inputTaxAccount(component: string, rate: unknown): AccountRef {
  const k = componentKey(component);
  const label = componentLabel(component);
  if (rate === null || rate === undefined) {
    return head(`tax.input.${k}`, `Input ${label}`, 'asset', 'duties_taxes');
  }
  const r = rateKey(rate);
  return head(
    `tax.input.${k}.${r}`,
    `Input ${label} @ ${r}%`,
    'asset',
    'duties_taxes',
  );
}

/** One head per expense category, named after it (`expense.cat.<id>`). */
export function expenseAccount(
  categoryId: string | null | undefined,
  categoryName: string | null | undefined,
): AccountRef {
  const id = (categoryId ?? '').toLowerCase();
  if (!/^[a-z0-9-]{1,64}$/.test(id))
    return templateAccount('expense.uncategorised');
  const name = (categoryName ?? '').trim().slice(0, 120) || 'Expenses';
  return head(`expense.cat.${id}`, name, 'expense', 'indirect_expenses');
}

/**
 * The CGST/SGST/UTGST part of a slab is half its rate; IGST, cess and any
 * other regime's component carry the slab rate. Used only when a breakdown
 * gives a component's amount per slab but not its own rate.
 */
export function componentRate(component: string, slabRate: number): number {
  return /^(cgst|sgst|utgst)$/i.test(component.trim())
    ? slabRate / 2
    : slabRate;
}

/** The money head a sale's payment lands in, by `ORDER_PAYMENT_METHODS`. */
export function paymentMethodAccount(
  method: string | null | undefined,
): AccountRef {
  switch (method) {
    case 'cash':
      return templateAccount('cash');
    case 'card':
      return templateAccount('card_clearing');
    case 'upi':
      return templateAccount('upi_clearing');
    case 'net_banking':
      return templateAccount('bank');
    case 'wallet':
      return templateAccount('wallet_clearing');
    case 'razorpay':
    case 'stripe':
      return templateAccount('gateway_clearing');
    case 'aggregator':
      return templateAccount('aggregator_receivable');
    case 'return_credit':
      return templateAccount('return_credit_liability');
    // RX-48: spending stored value lowers the liability it was held in.
    case 'store_credit':
      return templateAccount('wallet_liability');
    case 'gift_voucher':
      return templateAccount('gift_voucher_liability');
    // RX-31: on account stays in Sundry debtors (the projector posts no
    // payment entry for it: the invoice's debit is the receivable).
    case 'on_account':
      return templateAccount('debtors');
    default:
      return templateAccount('other_clearing');
  }
}

/**
 * The head a refund leaves from: `original` = the payment's own head; an
 * exchange (`exchange_credit`) or a refunded credit tender (`return_credit`)
 * goes back to the Return Credit liability (ORD-5); `cash`/`other` as named.
 */
export function refundMethodAccount(
  refundMethod: string | null | undefined,
  paymentMethod: string | null | undefined,
): AccountRef {
  switch (refundMethod) {
    case 'original':
      return paymentMethodAccount(paymentMethod);
    case 'exchange_credit':
    case 'return_credit':
      return templateAccount('return_credit_liability');
    // RX-48: a return settled to the wallet, or a wallet / voucher payment
    // given back onto it, raises that liability again.
    case 'store_credit':
      return templateAccount('wallet_liability');
    case 'gift_voucher':
      return templateAccount('gift_voucher_liability');
    // RX-31: back onto the customer's account (lowers the receivable).
    case 'on_account':
      return templateAccount('debtors');
    case 'cash':
      return templateAccount('cash');
    default:
      return templateAccount('other_clearing');
  }
}

/** The head an expense is paid from, by `EXPENSE_PAYMENT_METHODS`. */
export function expenseMethodAccount(
  method: string | null | undefined,
): AccountRef {
  switch (method) {
    case 'cash':
      return templateAccount('cash');
    case 'upi':
    case 'card':
    case 'bank_transfer':
    case 'cheque':
      return templateAccount('bank');
    default:
      return templateAccount('other_clearing');
  }
}

/**
 * RX-29: one account per counterpart outlet for stock moved between two
 * businesses (Tally's Branch / Divisions group): `inter_branch.<businessId>`.
 * The source's balance is a debit (goods it sent), the destination's a credit
 * (goods it took in); across the pair they net to zero once the transfer is
 * closed (an invoice transfer: once its credit note is issued).
 */
export function interBranchAccount(
  otherBusinessId: string,
  otherName: string | null | undefined,
): AccountRef {
  const id = otherBusinessId.toLowerCase();
  if (!/^[a-z0-9-]{1,64}$/.test(id)) {
    throw new Error(
      `Not a business id for a branch account: ${otherBusinessId}`,
    );
  }
  const name = (otherName ?? '').replace(/\s+/g, ' ').trim().slice(0, 100);
  return head(
    `inter_branch.${id}`,
    name ? `Branch: ${name}` : 'Branch account',
    'liability',
    'branch_divisions',
  );
}

/** Where a supplier is paid from, by `VENDOR_PAYMENT_SOURCES`. */
export function vendorPaymentSourceAccount(
  paidFrom: string | null | undefined,
): AccountRef {
  switch (paidFrom) {
    case 'cash_drawer':
    case 'cash_in_hand':
      return templateAccount('cash');
    case 'bank':
      return templateAccount('bank');
    default:
      return templateAccount('other_clearing');
  }
}
