export interface AccountingExportData {
  businessName: string;
  startDate: Date;
  endDate: Date;
  orders: AccountingOrder[];
  payments: AccountingPayment[];
  expenses: AccountingExpense[];
  refunds: AccountingRefund[];
}

export interface AccountingOrder {
  orderNumber: string;
  date: Date;
  subtotal: number;
  tax: number;
  discount: number;
  total: number;
  status: string;
  paymentStatus: string;
  orderType: string;
  customerName: string;
}

export interface AccountingPayment {
  paymentNumber: string;
  date: Date;
  orderNumber: string;
  amount: number;
  method: string;
  status: string;
  taxAmount: number;
}

export interface AccountingExpense {
  date: Date;
  title: string;
  category: string;
  vendor: string;
  amount: number;
  taxAmount: number;
  paymentMethod: string;
  status: string;
}

export interface AccountingRefund {
  date: Date;
  paymentNumber: string;
  amount: number;
  reason: string;
  method: string;
}

export interface AccountingProvider {
  readonly name: string;
  readonly format: string;
  generateExport(data: AccountingExportData): Promise<Buffer>;
}
