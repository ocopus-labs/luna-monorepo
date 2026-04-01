export interface CashTransaction {
  id: string;
  type: 'payment' | 'refund' | 'payout' | 'adjustment';
  amount: number;
  orderId?: string;
  orderNumber?: string;
  paymentId?: string;
  description?: string;
  performedBy: string;
  performedAt: string;
}

export interface Denominations {
  [denomination: string]: number;
}
