import type { BusinessId, PaymentId, UserId } from '@ocopus/domain';
import { randomUUID } from 'crypto';
import {
  STORE_CREDIT_TENDER,
  formatVoucherNumber,
  isStoredValueTender,
} from '@ocopus/domain';
import {
  assertStoredValueTenderShape,
  redeemVoucherTx,
  spendWalletTx,
} from 'src/lib/stored-value';
import type { OfflineContext } from 'src/lib/sync/offline-context';
import type { CreatePaymentDto } from '../dto';
import type { StoredValueSpend, Tx } from './payment-tx.types';

/** One stored-value spend: the payment it names and the locked order's owner. */
export interface StoredValueRequest {
  businessId: BusinessId;
  staffId: UserId;
  dto: CreatePaymentDto;
  paymentId: PaymentId;
  customerId: string | null;
  currency: string;
}

/** A stored-value tender on the locked order. */
export type StoredValueTender = Omit<StoredValueRequest, 'paymentId'> & {
  offline?: OfflineContext;
};

/** What a stored-value tender spent, and the payment id it minted. */
export interface StoredValueOutcome {
  paymentId: PaymentId;
  storedValue: StoredValueSpend;
}

/** RX-48: spend the wallet or voucher a payment names (in its transaction). */
export async function spendStoredValueTx(
  tx: Tx,
  p: StoredValueRequest,
): Promise<StoredValueSpend> {
  if ((p.dto.method as string) === STORE_CREDIT_TENDER) {
    const spent = await spendWalletTx(tx, {
      businessId: p.businessId,
      customerId: p.customerId,
      paymentId: p.paymentId,
      orderId: p.dto.orderId,
      amount: p.dto.amount,
      currency: p.currency,
      staffId: p.staffId,
    });
    return {
      kind: 'wallet',
      walletId: spent.walletId,
      balanceAfter: spent.balanceAfter,
    };
  }
  const redeemed = await redeemVoucherTx(tx, {
    businessId: p.businessId,
    voucherCode: p.dto.voucherCode ?? '',
    paymentId: p.paymentId,
    orderId: p.dto.orderId,
    amount: p.dto.amount,
    currency: p.currency,
    staffId: p.staffId,
  });
  return {
    kind: 'voucher',
    voucherId: redeemed.voucherId,
    voucherNumber: formatVoucherNumber(redeemed.number),
    balanceAfter: redeemed.balanceAfter,
  };
}

/**
 * RX-48: spend store credit or a gift voucher under its row lock, in the
 * payment's transaction (after the order's lock): refused here rolls the
 * payment back. Server-held, so never from a synced command. The payment's
 * id is minted first so the spend entry names it. Null for any other tender.
 */
export async function spendStoredValueTender(
  tx: Tx,
  t: StoredValueTender,
): Promise<StoredValueOutcome | null> {
  if (!isStoredValueTender(t.dto.method)) return null;
  assertStoredValueTenderShape(t.dto, t.offline);
  const paymentId = randomUUID();
  const storedValue = await spendStoredValueTx(tx, {
    businessId: t.businessId,
    staffId: t.staffId,
    dto: t.dto,
    paymentId,
    customerId: t.customerId,
    currency: t.currency,
  });
  return { paymentId, storedValue };
}
