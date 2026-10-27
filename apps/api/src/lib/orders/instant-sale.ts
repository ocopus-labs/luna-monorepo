import type { Payment, Prisma } from '@prisma/client';
import type { OrderPaymentMethod } from '@ocopus/domain';
import type { OfflineContext } from 'src/lib/sync/offline-context';

/**
 * ORD-3: the instant sale port. The order core records an instant sale's
 * tenders inside its own create transaction through this token; the payment
 * module provides it (`PaymentService`). The core never imports the payment
 * module, so its specs and the module graph stay as they were.
 */
export const INSTANT_SALE_PAYMENTS = Symbol('INSTANT_SALE_PAYMENTS');

/** One tender of an instant sale (the order DTO's `settle.payments[]`). */
export interface InstantSaleTender {
  method: OrderPaymentMethod;
  amount: number;
  cashReceived?: number;
  tipAmount?: number;
  transactionReference?: string;
  /** OFF-06, offline only: a card's last 4 digits. */
  cardLast4?: string;
  /** OFF-06, offline only: the terminal slip's approval code. */
  approvalCode?: string;
  /** OFF-06, offline only: a UPI reference (UTR or its last 4). */
  upiReference?: string;
  /** ORD-5: the return credit a `return_credit` tender spends. */
  returnCreditId?: string;
  /** RX-48: the code a `gift_voucher` tender spends (never stored). */
  voucherCode?: string;
}

/** The order DTO's `settle`. */
export interface InstantSaleSettle {
  payments: InstantSaleTender[];
  lateCash?: boolean;
}

/** Who asked, for the drawer rules and the audit rows. */
export interface InstantSaleRequestContext {
  ipAddress?: string;
  userAgent?: string;
  /** MANAGER+ may record late cash. */
  actorRole?: string;
}

/** What one tender recorded. */
export interface InstantSaleTenderOutcome {
  payment: Payment;
  newBalance: number;
  newPaymentStatus: 'paid' | 'partial';
  drawerRecorded?: boolean;
  lateCashSessionId?: string;
  invoiceNumber?: string;
}

/** What an instant sale's tenders recorded. */
export interface InstantSaleTenders {
  outcomes: InstantSaleTenderOutcome[];
  /** Cash change handed back, over every cash tender. */
  change: number;
  drawerRecorded?: boolean;
  lateCashSessionId?: string;
}

export interface InstantSalePayments {
  /** Checks before the transaction (methods, cash handed over, drawer, ids). */
  prepareInstantSale(
    businessId: string,
    settle: InstantSaleSettle,
    context?: InstantSaleRequestContext,
    offline?: OfflineContext,
  ): Promise<void>;
  /** Every tender, inside the order's create transaction. */
  recordInstantSaleTx(
    tx: Prisma.TransactionClient,
    p: {
      businessId: string;
      staffId: string;
      orderId: string;
      settle: InstantSaleSettle;
      context?: InstantSaleRequestContext;
      offline?: OfflineContext;
    },
  ): Promise<InstantSaleTenders>;
  /** After the commit: the money-changed event and a drawer warning. */
  afterInstantSale(
    businessId: string,
    orderId: string,
    drawerRecorded: boolean | undefined,
  ): Promise<{ code: 'CASH_NOT_IN_DRAWER'; message: string } | undefined>;
}
