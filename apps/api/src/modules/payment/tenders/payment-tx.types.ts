import type { BusinessId, PaymentId, UserId } from '@ocopus/domain';
import type { Payment, Prisma } from '@prisma/client';
import type { CashDrawerService } from 'src/modules/cash-drawer';
import type { OfflineContext } from 'src/lib/sync/offline-context';
import type { CreatePaymentDto } from '../dto';

export type Tx = Prisma.TransactionClient;

/** Who took a payment and from where (audit), and their role (QA P0-3). */
export interface PaymentRequestContext {
  ipAddress?: string;
  userAgent?: string;
  /** The caller's business role: MANAGER+ may record late cash. */
  actorRole?: string;
  /**
   * QA-5: money a delivery rider collected at the door, recorded from the
   * rider link (no staff user). Like a till's offline cash it is money
   * already taken, so it is never refused for a closed drawer: the open
   * drawer takes it, else it is late cash in the most recent session (the
   * OFF-06 / QA P0-3 path), else (no session yet, or drawers opted out,
   * CQ-3) no drawer. UPI is recorded `unverified` until a manager checks it.
   */
  riderCollection?: RiderCollection;
}

/** QA-5: the delivery a rider's collection belongs to. */
export interface RiderCollection {
  deliveryId: string;
  driverId: string | null;
}

/** RX-48: what a stored-value payment spent (ids, never a voucher code). */
export type StoredValueSpend =
  | { kind: 'wallet'; walletId: string; balanceAfter: number }
  | {
      kind: 'voucher';
      voucherId: string;
      voucherNumber: string;
      balanceAfter: number;
    };

/** What one payment's transaction body recorded (`applyPaymentTx`). */
export interface PaymentTxOutcome {
  payment: Payment;
  orderNumber: string;
  newBalance: number;
  newPaymentStatus: 'paid' | 'partial';
  drawerRecorded?: boolean;
  lateCashSessionId?: string;
  /** Assigned when this payment settled the order (tax invoicing on). */
  invoiceNumber?: string;
}

/** OFF-06: the offline card/UPI details, already checked. */
export type OfflineTender = OfflineContext['tender'];

/** The input of one payment's transaction body (`applyPaymentTx`). */
export interface ApplyPaymentInput {
  businessId: BusinessId;
  staffId: UserId;
  dto: CreatePaymentDto;
  context?: PaymentRequestContext;
  offline?: OfflineContext;
  fingerprint: string;
  paymentNumber: string;
  change: number;
  tip: number;
  offlineMoney: boolean;
  offlineCash: boolean;
  /** The client-minted payment id (sync path). */
  paymentId?: PaymentId;
  /** OFF-06: the offline card/UPI details, already checked. */
  tender?: OfflineTender;
  /** ORD-3: a tender of an instant sale, in the order's create transaction. */
  embedded?: boolean;
}

/** The drawer calls a cash tender makes. */
export type CashDrawerPort = Pick<
  CashDrawerService,
  | 'recordTransaction'
  | 'recordOfflineCash'
  | 'recordLateCash'
  | 'usesDrawers'
  | 'hasDrawerHistory'
  | 'hasOpenSession'
>;

/** The order fields the invoice number and the loyalty earn read. */
export interface SettlingOrder {
  id: string;
  customerId: string | null;
  status: string;
  pricing: unknown;
  orderNumber: string;
  invoiceNumber?: string | null;
  taxRegime?: string | null;
}

/** What the payment transaction body needs from the facade. */
export interface PaymentTxDeps {
  cashDrawer: CashDrawerPort;
  /** Invoice number for an order this payment settles (ORD-24). */
  assignInvoiceNumber: (
    tx: Tx,
    businessId: BusinessId,
    order: SettlingOrder,
  ) => Promise<string | undefined>;
  /** QA P2-8: the settling payment's loyalty earn. */
  earnOnSettlement: (
    tx: Tx,
    businessId: BusinessId,
    order: SettlingOrder,
  ) => Promise<void>;
}
