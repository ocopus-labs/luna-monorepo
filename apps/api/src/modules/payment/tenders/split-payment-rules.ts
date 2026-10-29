import { BadRequestException, ConflictException } from '@nestjs/common';
import {
  GIFT_VOUCHER_TENDER,
  ON_ACCOUNT_TENDER,
  STORE_CREDIT_TENDER,
} from '@ocopus/domain';
import { RETURN_CREDIT_TENDER } from 'src/lib/orders/return-credit';
import type { SplitPaymentItemDto } from '../dto';
import { assertManualMethod } from './tender-rules';
import { cashFallsShort } from './cash-tender';

/** A tender taken only as its own payment, never as a part of a split. */
interface OwnPaymentTender {
  method: string;
  code: string;
  message: string;
}

/**
 * Tenders refused as a split part, in the order they are checked:
 * RX-31 on account (its limit check needs the customer's lock), ORD-5
 * return credit, RX-48 store credit and gift vouchers (one at a time).
 */
const OWN_PAYMENT_TENDERS: readonly OwnPaymentTender[] = [
  {
    method: ON_ACCOUNT_TENDER,
    code: 'ON_ACCOUNT_TENDER_INVALID',
    message: 'Put the bill on account as its own payment, then split the rest.',
  },
  {
    method: RETURN_CREDIT_TENDER,
    code: 'RETURN_CREDIT_TENDER_INVALID',
    message: 'Take return credit as its own payment, then split the rest.',
  },
  {
    method: STORE_CREDIT_TENDER,
    code: 'WALLET_TENDER_INVALID',
    message: 'Take store credit as its own payment, then split the rest.',
  },
  {
    method: GIFT_VOUCHER_TENDER,
    code: 'VOUCHER_TENDER_INVALID',
    message: 'Take the voucher as its own payment, then split the rest.',
  },
];

/** 409: the split's idempotency key was already used. */
export function duplicateSplitPayment(): ConflictException {
  return new ConflictException(
    'Duplicate payment: this request has already been processed',
  );
}

/** A tender that must be its own payment: 400 with its code. */
function assertNotOwnPaymentTender(method: string): void {
  const own = OWN_PAYMENT_TENDERS.find((t) => t.method === method);
  if (own) {
    throw new BadRequestException({ code: own.code, message: own.message });
  }
}

/** Same per-row invariants as a single payment (ORD-18). */
function assertSplitLeg(p: SplitPaymentItemDto): void {
  assertManualMethod(p.method);
  assertNotOwnPaymentTender(p.method);
  if (p.amount < 0.01) {
    throw new BadRequestException('Each split payment must be at least 0.01');
  }
  // CH-FX1: rounded, and 0 = not stated, as for a single payment.
  if (cashFallsShort(p)) {
    throw new BadRequestException('Cash received is less than payment amount');
  }
}

/** At least one part, each a manual tender of at least 0.01. */
export function assertSplitLegs(
  payments: SplitPaymentItemDto[] | undefined,
): void {
  if (!Array.isArray(payments) || payments.length === 0) {
    throw new BadRequestException('A split payment needs at least one part');
  }
  for (const p of payments) assertSplitLeg(p);
}
