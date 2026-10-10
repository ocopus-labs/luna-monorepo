export interface CashTransaction {
  id: string;
  type: 'payment' | 'refund' | 'payout' | 'adjustment';
  amount: number;
  orderId?: string;
  orderNumber?: string;
  paymentId?: string;
  description?: string;
  /** True for the cash part of a split payment. */
  split?: boolean;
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
