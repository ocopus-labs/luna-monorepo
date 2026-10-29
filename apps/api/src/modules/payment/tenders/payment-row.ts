import type { Order, Prisma } from '@prisma/client';
import type { PaymentId, SplitShare } from '@ocopus/domain';
import { generateReceiptNumber } from 'src/lib/common';
import { sealContact, sealJson } from 'src/lib/crypto';
import type { OfflineContext } from 'src/lib/sync/offline-context';
import type { TaxDetails } from '../interfaces';
import type {
  ApplyPaymentInput,
  OfflineTender,
  RiderCollection,
  StoredValueSpend,
} from './payment-tx.types';
import type { PaymentVerification } from './offline-tender';

/** The order's pricing as a payment's tax details copy it. */
interface StoredPricing {
  subtotal: number;
  taxRate: number;
  taxAmount: number;
  total: number;
  taxBreakdown?: {
    regime: string;
    componentTotals: Record<string, number>;
    totalTax: number;
  };
}

export function taxDetailsFor(rawPricing: unknown): TaxDetails {
  const pricing = rawPricing as StoredPricing;
  return {
    subtotal: pricing.subtotal,
    taxRate: pricing.taxRate,
    taxAmount: pricing.taxAmount,
    total: pricing.total,
    ...(pricing.taxBreakdown && {
      taxBreakdown: {
        regime: pricing.taxBreakdown.regime,
        componentTotals: pricing.taxBreakdown.componentTotals,
        totalTax: pricing.taxBreakdown.totalTax,
      },
    }),
  };
}

/** Everything one payment row is written from, on the locked order. */
export interface PaymentRowFacts {
  input: ApplyPaymentInput;
  order: Order;
  verification: PaymentVerification;
  /** Copied from the order's pricing before any tender ran. */
  taxDetails: TaxDetails;
  /** RX-48: the id minted for the spend entry to name. */
  storedValuePaymentId?: string;
  storedValue: StoredValueSpend | null;
  split: SplitShare | null;
}

/**
 * OFF-05a: the capture time dates the supply (tax period) only when the
 * money was taken offline and the device clock is trusted (inside the
 * grant window: no `clock_suspect`). A command captured online, or with a
 * suspect clock, keeps its capture time in `sync_commands` and the audit
 * row only.
 */
function offlineRowPart(
  offline: OfflineContext | undefined,
  paymentId: PaymentId | undefined,
): Record<string, unknown> {
  if (!offline) return {};
  return {
    ...(paymentId && { id: paymentId }),
    ...(!offline.online &&
      !offline.flags.has('clock_suspect') && {
        clientCapturedAt: offline.capturedAt,
      }),
  };
}

function riderReceiptPart(rider: RiderCollection | undefined) {
  return rider ? { collectedBy: 'rider', deliveryId: rider.deliveryId } : {};
}

/** OFF-06: only the last 4 and the approval code, never more. */
function tenderReceiptPart(tender: OfflineTender) {
  return {
    ...(tender?.cardLast4 && { cardLast4: tender.cardLast4 }),
    ...(tender?.approvalCode && { approvalCode: tender.approvalCode }),
    ...(tender?.upiReference && { upiReference: tender.upiReference }),
  };
}

/** ORD-5 / RX-48 / QA P2-1: what the payment spent or covers. */
function spendReceiptPart(f: PaymentRowFacts) {
  const { dto } = f.input;
  return {
    ...(dto.idempotencyKey && { idempotencyKey: dto.idempotencyKey }),
    // ORD-5: the return credit this payment spent.
    ...(dto.returnCreditId && { returnCreditId: dto.returnCreditId }),
    // RX-48: the wallet or voucher this payment spent (ids and the
    // balance left; never the voucher's code).
    ...(f.storedValue && {
      storedValue: f.storedValue as unknown as object,
    }),
    // QA P2-1: the share this payment covers (its own receipt).
    ...(f.split && { split: f.split as unknown as object }),
  };
}

function paymentReceipt(f: PaymentRowFacts): Prisma.InputJsonObject {
  const { dto, change, tip } = f.input;
  const tender = f.input.offlineMoney ? f.input.tender : undefined;
  return {
    ...riderReceiptPart(f.input.context?.riderCollection),
    receiptNumber: generateReceiptNumber(),
    generatedAt: new Date().toISOString(),
    paymentMethod: dto.method,
    amountPaid: dto.amount,
    change: change > 0 ? change : undefined,
    ...(tip > 0 && { tipAmount: tip }),
    transactionReference: dto.transactionReference ?? tender?.approvalCode,
    ...tenderReceiptPart(tender),
    ...spendReceiptPart(f),
  };
}

/** The ids a payment row is written with (minted, client or default). */
function rowIdentity(f: PaymentRowFacts): Record<string, unknown> {
  return {
    ...(f.storedValuePaymentId && { id: f.storedValuePaymentId }),
    ...(f.verification && { verification: f.verification }),
    ...offlineRowPart(f.input.offline, f.input.paymentId),
  };
}

/** The `payments` row one payment writes (`tx.payment.create` data). */
export function paymentRowData(
  f: PaymentRowFacts,
): Prisma.PaymentUncheckedCreateInput {
  const { businessId, staffId, dto, fingerprint, paymentNumber, tip } = f.input;
  return {
    ...rowIdentity(f),
    idempotencyHash: fingerprint,
    paymentNumber,
    businessId,
    orderId: dto.orderId,
    orderNumber: f.order.orderNumber,
    // Always inherit the order's currency. Re-reading the outlet here
    // would mislabel payments against orders placed before a currency
    // change.
    currency: f.order.currency,
    amount: dto.amount,
    // QA P0-5: its own column, outside the bill, sales and GST.
    tipAmount: tip,
    method: dto.method,
    status: 'completed',
    customerInfo: sealContact(dto.customerInfo, {
      untrusted: true,
    }) as object,
    // A JSON string (the envelope) in the Json column (PR-2).
    billingAddress:
      sealJson(dto.billingAddress, { untrusted: true }) ?? undefined,
    taxDetails: f.taxDetails as object,
    idempotencyKey: dto.idempotencyKey,
    // QA-5: a rider's collection has no staff user.
    processedBy: staffId || null,
    processedAt: new Date(),
    receipt: paymentReceipt(f),
  };
}
