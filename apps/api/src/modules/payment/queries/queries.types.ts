import type { BusinessId } from '@ocopus/domain';
import type { PrismaService } from 'src/modules/prisma';
import type { FiguredPayment, RefundFigures } from '../refunds';

/** What the payment reads need from the facade. */
export interface PaymentQueryDeps {
  prisma: PrismaService;
  /** Refund figures per payment (BE-FIN-25; a facade delegate). */
  refundFigures: (
    businessId: BusinessId,
    payments: ReadonlyArray<FiguredPayment>,
  ) => Promise<Map<string, RefundFigures>>;
}

/** Whether the caller may see a payment's contact details (MANAGER+). */
export interface ContactVisibility {
  revealContact?: boolean;
}

/** The finance page's payment list filters (BE-FIN-04, -05). */
export interface PaymentListQuery {
  method?: string;
  status?: string;
  from?: string;
  to?: string;
  limit?: number;
  offset?: number;
  scope?: 'own_shift';
  actorId?: string;
}

/** A payment export's filters (BE-FIN-16). */
export interface PaymentExportQuery {
  method?: string;
  status?: string;
  from?: string;
  to?: string;
}

/** The summary window: a range, a legacy day or a rolling period. */
export interface PaymentSummaryQuery {
  from?: string;
  to?: string;
  date?: string;
  period?: string;
}

/** The STAFF own-shift window (D12). */
export interface ListWindow {
  start: Date;
  end: Date | null;
  source: 'shift' | 'business_day';
}

/** One row of the payments CSV. */
export interface PaymentExportRow {
  paymentNumber: string;
  orderNumber: string;
  orderType: string | null;
  createdAt: Date;
  customerName: string;
  method: string;
  status: string;
  currency: string;
  amount: number;
  /** QA P0-5: the tip on top of `amount` (0 when none or not received). */
  tipAmount: number;
  refundedAmount: number;
  netAmount: number;
}
