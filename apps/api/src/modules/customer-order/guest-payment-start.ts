import type { BusinessId } from '@ocopus/domain';
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { isGuestFacingUrl } from 'src/lib/common/utils/frontend-url.util';
import { openContact } from 'src/lib/crypto';
import {
  isPayableOrderPaymentStatus,
  roundMoney,
  toCurrencyMinorUnits,
} from 'src/lib/payments';
import { onlineChargeOf } from './online-checkout';
import { assertQrOrderPayable } from './qr-order-guard';

/**
 * The preconditions of the guest payment starts on a tracking token (CH-2):
 * the UPI QR (`generatePublicPaymentQr`) and the Dodo checkout
 * (`createDodoPaymentSession`). Each check throws what the service threw
 * before the split, in the same order, except where CH-2b changed it: one
 * payable-status rule for every guest path, and Dodo amounts in the
 * currency's own minor unit.
 */

/** The order fields a guest payment start reads. */
export interface GuestPayableOrder {
  businessId: BusinessId;
  orderNumber: string;
  dailyNumber?: number | null;
  status: string;
  paymentStatus: string;
  orderSource: string | null;
  balanceDue: unknown;
}

/**
 * CH-2b: the one payable-status rule of every guest payment path (the UPI QR
 * by token, the Dodo checkout and the self-report), the same as the online
 * gateways' (`payableOrderWhere`): only a `pending` or `partial` order takes
 * a payment. Before, the self-report refused only `paid` (letting a refunded
 * order through) and the UPI QR checked no status at all. 400.
 */
export function assertGuestPayableStatus(order: {
  paymentStatus: string;
}): void {
  if (!isPayableOrderPaymentStatus(order.paymentStatus)) {
    throw new BadRequestException('Order is already paid');
  }
}

/** The tracker token must be this business's order: else a 404. */
export function assertOrderOfBusiness(
  order: { businessId: BusinessId },
  businessId: BusinessId,
): void {
  if (order.businessId !== businessId) {
    throw new NotFoundException('Order not found');
  }
}

/**
 * The amount and note of a UPI QR drawn for a placed order (CUS-29): the
 * order's balance due rounded to the paisa, never the client's figure. A
 * cancelled order is a 400; a till order's link is for its invoice (paid at
 * the counter, it may hold offline cash not synced yet), a 409; a table-QR
 * order must be accepted first (BE-QR-03); nothing due is a 400.
 */
export function upiQrForOrder(
  order: GuestPayableOrder,
  note: string | undefined,
): { amount: number; note: string } {
  if (order.status === 'cancelled') {
    throw new BadRequestException('This order was cancelled');
  }
  if (order.orderSource === 'pos') {
    throw new ConflictException({
      code: 'SELF_REPORT_NOT_AVAILABLE',
      message: 'Pay at the counter. The restaurant marks your bill paid.',
    });
  }
  assertGuestPayableStatus(order);
  assertQrOrderPayable(order);
  const amount = roundMoney(Number(order.balanceDue));
  if (!(amount > 0)) {
    throw new BadRequestException('Nothing is due on this order');
  }
  return {
    amount,
    note: note ?? `Order ${order.dailyNumber ?? order.orderNumber}`,
  };
}

/** A QR is only drawn for a positive amount (token or client figure). */
export function assertQrAmount(amount: number | undefined): void {
  if (!(Number(amount) > 0)) {
    throw new BadRequestException('An amount or a tracking token is required');
  }
}

/** The Dodo checkout can't start on a paid or cancelled order (400). */
export function assertDodoOrderOpen(order: GuestPayableOrder): void {
  assertGuestPayableStatus(order);
  if (order.status === 'cancelled') {
    throw new BadRequestException('This order was cancelled');
  }
}

/**
 * The gateway sends the customer back here: it must be our own frontend or
 * guest origin (PR D1), never an arbitrary site (CUS-29, open redirect).
 */
export function assertGuestReturnUrl(returnUrl: string): void {
  if (!isGuestFacingUrl(returnUrl)) {
    throw new BadRequestException({
      code: 'INVALID_RETURN_URL',
      message: 'The return address must be on this site.',
    });
  }
}

/** The order fields the Dodo checkout request reads. */
export interface DodoCheckoutOrder {
  id: string;
  businessId: BusinessId;
  orderNumber: string;
  customerInfo: unknown;
  balanceDue: unknown;
  currency?: string | null;
}

/**
 * The Dodo checkout request for an order: what is still due (not the order
 * total, which would overcharge an order that is already partly paid), in
 * the order's currency (CH-1b `onlineChargeOf`), in that currency's
 * smallest unit (CH-2b: paise for INR, whole yen for JPY, fils for KWD;
 * was always ×100); the guest's
 * name and phone from the sealed contact. 400 when nothing is due.
 */
export function dodoCheckoutRequest(
  order: DodoCheckoutOrder,
  link: { trackingToken: string; returnUrl: string },
) {
  const customerInfo = openContact(order.customerInfo) as Record<
    string,
    string
  >;
  const charge = onlineChargeOf(order);
  return {
    orderId: order.id,
    orderNumber: order.orderNumber,
    trackingToken: link.trackingToken,
    businessId: order.businessId,
    amountInSmallestUnit: toCurrencyMinorUnits(charge.amount, charge.currency),
    currency: charge.currency,
    customerName: customerInfo.name || 'Customer',
    customerPhone: customerInfo.phone || '',
    returnUrl: link.returnUrl,
  };
}
