export interface CashTransaction {
  id: string;
  type: 'payment' | 'refund' | 'payout' | 'adjustment' | 'receipt';
  amount: number;
  orderId?: string;
  orderNumber?: string;
  paymentId?: string;
  description?: string;
  /** True for the cash part of a split payment. */
  split?: boolean;
  /**
   * OFF-06 (brief §8.3): cash a till took offline that synced after the
   * session it belongs to (open when the cash was taken) had closed. In the
   * session's totals; the session's expected amount and variance were
   * recomputed when it arrived.
   */
  late?: boolean;
  /**
   * QA P0-5: the cash tip inside `amount` (cash the guest left on top of
   * the bill). In the drawer's expected amount, reported apart from sales.
   */
  tip?: number;
  /** RX-07: a `payout` paying a supplier (`vendor_payments.id`). */
  vendorPaymentId?: string;
  /**
   * RX-31: a `receipt` (cash a customer paid against their account, put in
   * the drawer): `customer_receipts.id`. In the expected cash, never a sale.
   */
  customerReceiptId?: string;
  /**
   * RX-48: a `receipt` of cash for store credit (`wallet_entries.id` of the
   * top-up). In the expected cash, never a sale.
   */
  walletEntryId?: string;
  /**
   * RX-48: a `receipt` of cash for a gift voucher sold, or a `payout` of a
   * cancelled voucher's balance paid back (`gift_vouchers.id`).
   */
  giftVoucherId?: string;
  performedBy: string;
  performedAt: string;
}

export interface Denominations {
  [denomination: string]: number;
}

/**
 * Why a cash movement is in no drawer's reconciliation (load benchmark #5,
 * BE-FIN-24). Returned on a cash payment/refund response when the business
 * keeps drawers but none was open, so the POS can tell the cashier.
 */
export interface DrawerWarning {
  code: 'CASH_NOT_IN_DRAWER';
  message: string;
}
