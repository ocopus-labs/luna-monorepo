import type { BusinessId, PaymentId, UserId } from '@ocopus/domain';
import { BadRequestException } from '@nestjs/common';
import {
  RETURN_CREDIT_TENDER,
  assertCreditReference,
  redeemReturnCreditTx,
} from 'src/lib/orders/return-credit';
import type { OfflineContext } from 'src/lib/sync/offline-context';
import type { CreatePaymentDto } from '../dto';
import type { TenderShape } from './tender-rules';
import type { Tx } from './payment-tx.types';

/** A number with a fraction of a paisa (10.005). */
function hasSubPaisa(amount: number | undefined): boolean {
  if (typeof amount !== 'number') return false;
  return Math.abs(Math.round(amount * 100) - amount * 100) > 1e-6;
}

/** A tip or cash handed over rides the tender. */
function carriesTipOrCash(t: TenderShape): boolean {
  return (t.tipAmount ?? 0) > 0 || (t.cashReceived ?? 0) > 0;
}

/**
 * ORD-5: a `return_credit` tender names its credit (and only it may), no
 * tip or cash rides it, and it is never taken from a synced command:
 * credits are held by the server (`OFFLINE_RETURN_CREDIT_NOT_ALLOWED`).
 */
export function assertCreditTender(t: TenderShape, offline?: unknown): void {
  assertCreditReference(t.method, t.returnCreditId);
  if (t.method !== RETURN_CREDIT_TENDER) return;
  if (offline) {
    throw new BadRequestException({
      code: 'OFFLINE_RETURN_CREDIT_NOT_ALLOWED',
      message:
        'Return credit is checked by the server. Take it once this device is online.',
    });
  }
  // Whole paise only: the redemption and the payment row must agree to
  // the paisa (a Decimal(12,2) column would round 10.005 up, JS down).
  if (hasSubPaisa(t.amount)) {
    throw new BadRequestException({
      code: 'RETURN_CREDIT_TENDER_INVALID',
      message: 'A return-credit payment is in whole paise.',
    });
  }
  if (carriesTipOrCash(t)) {
    throw new BadRequestException({
      code: 'RETURN_CREDIT_TENDER_INVALID',
      message: 'A return-credit payment carries no tip or cash.',
    });
  }
}

/** A return-credit tender, once its payment row is written. */
export interface ReturnCreditTender {
  businessId: BusinessId;
  staffId: UserId;
  dto: CreatePaymentDto;
  paymentId: PaymentId;
  currency: string;
  /** The sale's customer, from the order read under its payment lock. */
  saleCustomerId: string | null;
  offline?: OfflineContext;
}

/**
 * ORD-5: spend the return credit under its row lock, in the payment's
 * transaction (after the order's lock): refused here rolls the payment
 * back. Credits are server-held, so never from a synced command. The
 * credit's balance left; undefined for any other tender.
 */
export async function redeemReturnCreditTender(
  tx: Tx,
  t: ReturnCreditTender,
): Promise<number | undefined> {
  if (t.dto.method !== RETURN_CREDIT_TENDER) return undefined;
  assertCreditTender(t.dto, t.offline);
  const redeemed = await redeemReturnCreditTx(tx, {
    businessId: t.businessId,
    creditId: t.dto.returnCreditId,
    paymentId: t.paymentId,
    orderId: t.dto.orderId,
    saleCustomerId: t.saleCustomerId,
    amount: t.dto.amount,
    currency: t.currency,
    staffId: t.staffId,
  });
  return redeemed.balanceAfter;
}
