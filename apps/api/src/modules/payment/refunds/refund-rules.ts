import {
  BadRequestException,
  ConflictException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  GIFT_VOUCHER_TENDER,
  ON_ACCOUNT_TENDER,
  STORE_CREDIT_TENDER,
  isStoredValueTender,
} from '@ocopus/domain';
import {
  EXCHANGE_CREDIT_METHOD,
  RETURN_CREDIT_TENDER,
} from 'src/lib/orders/return-credit';
import type { GatewayName } from './refund.types';

const WALLET = STORE_CREDIT_TENDER as string;
const VOUCHER = GIFT_VOUCHER_TENDER as string;

/** How a payment was made, and how its refund is asked to go back. */
export interface RefundMethods {
  paymentMethod: string;
  refundMethod: string;
}

/** A payment made with stored value (a wallet or a gift voucher). */
function paidWithStoredValue(m: RefundMethods): boolean {
  return m.paymentMethod === WALLET || m.paymentMethod === VOUCHER;
}

/** What a voucher payment may be refunded onto: its voucher, or the wallet. */
function voucherCanTake(m: RefundMethods): boolean {
  return m.refundMethod === VOUCHER || m.refundMethod === WALLET;
}

/** RX-48: store credit goes back to the wallet, and only it (or a voucher). */
function walletRefusal(m: RefundMethods): BadRequestException | null {
  if (m.paymentMethod === WALLET && m.refundMethod !== WALLET) {
    return new BadRequestException({
      code: 'WALLET_REFUND_TO_WALLET',
      message:
        'This was paid with store credit. Refund it back to the customer’s store credit.',
    });
  }
  if (!paidWithStoredValue(m) && m.refundMethod === WALLET) {
    return new BadRequestException({
      code: 'WALLET_REFUND_TO_WALLET',
      message:
        'Only a store credit or gift voucher payment is refunded to store credit. Make a return to the wallet instead.',
    });
  }
  return null;
}

/**
 * RX-48: a voucher payment goes back onto its voucher, or (a voucher closed
 * or past its expiry since) to the bill's customer's store credit; only a
 * voucher payment goes onto a voucher.
 */
function voucherRefusal(m: RefundMethods): BadRequestException | null {
  if (m.paymentMethod === VOUCHER && !voucherCanTake(m)) {
    return new BadRequestException({
      code: 'VOUCHER_REFUND_TO_VOUCHER',
      message:
        'This was paid with a gift voucher. Refund it back onto the voucher, or to the customer’s store credit.',
    });
  }
  if (m.paymentMethod !== VOUCHER && m.refundMethod === VOUCHER) {
    return new BadRequestException({
      code: 'VOUCHER_REFUND_TO_VOUCHER',
      message: 'Only a gift voucher payment is refunded onto a voucher.',
    });
  }
  return null;
}

/**
 * RX-48: stored value is never turned into money. A `store_credit`
 * payment is refunded only back onto the wallet and a `gift_voucher`
 * payment onto its voucher; and only such a payment can be refunded that
 * way. (A wallet payment asked onto a voucher is the wallet's refusal.)
 */
export function assertStoredValueRefund(m: RefundMethods): void {
  const refusal = walletRefusal(m) ?? voucherRefusal(m);
  if (refusal) throw refusal;
}

/**
 * AG-02: money paid to the app goes back through the app (the app refunds
 * its customer and pays the restaurant less), so a refund of an
 * `aggregator` payment is method `aggregator`, never cash out of the
 * drawer, a card or a gateway; and only such a payment can be refunded
 * that way.
 */
export function assertRefundMethod(m: RefundMethods): void {
  const onAccount = m.paymentMethod === ON_ACCOUNT_TENDER;
  // RX-31: a bill put on account is refunded back onto the account (a
  // credit note that lowers the receivable), never in money: no money came.
  if (onAccount !== (m.refundMethod === ON_ACCOUNT_TENDER)) {
    throw new BadRequestException({
      code: 'ON_ACCOUNT_REFUND_TO_ACCOUNT',
      message: onAccount
        ? "This bill is on the customer's account. Refund it back onto the account."
        : "Only a bill put on the customer's account is refunded onto it.",
    });
  }
  const app = m.paymentMethod === 'aggregator';
  if (app !== (m.refundMethod === 'aggregator')) {
    throw new BadRequestException({
      code: 'AGGREGATOR_PAYMENT_NOT_MANUAL',
      message: app
        ? 'This order was paid to the app. Refund it back to the app.'
        : 'Only an app order is refunded back to the app.',
    });
  }
}

/**
 * ORD-5: return credit is never turned into money. A `return_credit`
 * payment is refunded only back onto its credit (method `return_credit`),
 * and only such a payment can be.
 */
export function assertReturnCreditRefund(m: RefundMethods): void {
  if (
    (m.paymentMethod === RETURN_CREDIT_TENDER) !==
    (m.refundMethod === RETURN_CREDIT_TENDER)
  ) {
    throw creditRefundAsCredit();
  }
}

/** ORD-5: return credit goes back as credit, never as money. */
export function creditRefundAsCredit(): UnprocessableEntityException {
  return new UnprocessableEntityException({
    code: 'RETURN_CREDIT_REFUND_AS_CREDIT',
    message:
      'Part of this bill was paid with return credit. Give it back as return credit (a return to the original payment or as exchange credit, or a refund of that payment back onto its credit).',
  });
}

/** A refund on this payment is already in flight (D4 / BE-FIN-09). */
export function refundInProgress(): ConflictException {
  return new ConflictException({
    code: 'REFUND_IN_PROGRESS',
    message:
      'A refund on this payment is already being processed. Check again in a few minutes.',
  });
}

/** The payment fields that say which gateway, if any, settled it. */
export interface GatewayCharge {
  gateway?: string | null;
  gatewayType?: string | null;
  gatewayPaymentId?: string | null;
}

/** A refund handed back outside the gateway (cash, other, stored value). */
function refundedOutsideGateway(refundMethod: string): boolean {
  if (refundMethod === 'cash' || refundMethod === 'other') return true;
  // RX-48: credit to the wallet or back onto a voucher never reaches a gateway.
  return isStoredValueTender(refundMethod);
}

/**
 * The gateway a refund must go back through, or null for a local refund.
 * A Razorpay / Stripe payment that we settled (it carries the gateway's
 * payment id) is refunded through that gateway with the business's own
 * keys — unless staff hand the money back another way: `cash` (out of the
 * drawer) or `other` (already refunded outside the system, e.g. in the
 * gateway dashboard). Manually recorded "razorpay"/"stripe" payments have no
 * gateway id and stay local.
 */
export function gatewayFor(
  payment: GatewayCharge,
  refundMethod: string,
): GatewayName | null {
  const gateway = payment.gateway ?? payment.gatewayType ?? null;
  if (gateway !== 'razorpay' && gateway !== 'stripe') return null;
  if (!payment.gatewayPaymentId) return null;
  if (refundedOutsideGateway(refundMethod)) return null;
  return gateway;
}

/**
 * QA P2-13: a refund handed back in cash for a payment that took no cash
 * (card, UPI, wallet, a gateway…). App orders are refunded to the app.
 */
export function isCashRefundOfNonCash(m: RefundMethods): boolean {
  return (
    m.refundMethod === 'cash' &&
    m.paymentMethod !== 'cash' &&
    m.paymentMethod !== 'aggregator'
  );
}

/** QA P2-13: the warning a cash refund of a non-cash payment returns. */
export function cashForNonCashWarning(paidBy: string): {
  code: 'REFUND_CASH_FOR_NON_CASH';
  message: string;
  paidBy: string;
} {
  return {
    code: 'REFUND_CASH_FOR_NON_CASH',
    message:
      'This payment was not made in cash, but the refund was given in cash. It is taken out of the drawer count.',
    paidBy,
  };
}

/** The refund methods a return gives regardless of its payment's own. */
function fixedReturnMethod(m: RefundMethods): string | null {
  // RX-31: what was put on account goes back onto the account, whatever
  // the return asked for (no money came in for it).
  if (m.paymentMethod === ON_ACCOUNT_TENDER) return ON_ACCOUNT_TENDER;
  // RX-48: store credit always goes back to the wallet it came from; a
  // return settled to the wallet credits every other payment there too.
  if (m.paymentMethod === WALLET) return STORE_CREDIT_TENDER;
  if (m.refundMethod === WALLET) return STORE_CREDIT_TENDER;
  if (m.refundMethod === EXCHANGE_CREDIT_METHOD) return EXCHANGE_CREDIT_METHOD;
  return null;
}

/**
 * RX-48: a voucher payment goes back onto its voucher (`original`), or as
 * credit (`fixedReturnMethod`); never as money.
 */
function voucherReturnMethod(m: RefundMethods): string {
  if (m.refundMethod === 'original') return GIFT_VOUCHER_TENDER;
  throw new BadRequestException({
    code: 'VOUCHER_REFUND_TO_VOUCHER',
    message:
      'Part of this bill was paid with a gift voucher. Give it back to the voucher (original payment), to the customer’s store credit, or as exchange credit.',
  });
}

/** ORD-5: return credit comes back as return credit, never as money. */
function creditReturnMethod(m: RefundMethods): string {
  if (m.refundMethod === 'original') return EXCHANGE_CREDIT_METHOD;
  throw creditRefundAsCredit();
}

/**
 * ORD-5: the refund method one payment of a return takes. `original` gives
 * a payment back its own method, except that return credit comes back as
 * return credit (`exchange_credit`); `exchange_credit` is credit for every
 * payment. Credit can never be turned into money: a `return_credit`
 * payment refunded in cash or another way is 422
 * `RETURN_CREDIT_REFUND_AS_CREDIT`.
 */
export function returnRefundMethodFor(m: RefundMethods): string {
  const fixed = fixedReturnMethod(m);
  if (fixed) return fixed;
  if (m.paymentMethod === VOUCHER) return voucherReturnMethod(m);
  if (m.paymentMethod === RETURN_CREDIT_TENDER) return creditReturnMethod(m);
  return m.refundMethod === 'original' ? m.paymentMethod : m.refundMethod;
}
