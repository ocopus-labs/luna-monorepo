import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { isGuestFacingUrl } from 'src/lib/common/utils/frontend-url.util';
import { openContact } from 'src/lib/crypto';
import { roundMoney } from 'src/lib/payments';
import { onlineChargeOf } from './online-checkout';
import { assertQrOrderPayable } from './qr-order-guard';

/**
 * The preconditions of the guest payment starts on a tracking token (CH-2):
 * the UPI QR (`generatePublicPaymentQr`) and the Dodo checkout
 * (`createDodoPaymentSession`). Each check throws exactly what the service
 * threw before the split, in the same order.
 */

/** The order fields a guest payment start reads. */
export interface GuestPayableOrder {
  businessId: string;
  orderNumber: string;
  dailyNumber?: number | null;
  status: string;
  paymentStatus: string;
  orderSource: string | null;
  balanceDue: unknown;
}

/** Payment statuses the Dodo checkout treats as already paid. */
const DODO_PAID_STATUSES = ['paid', 'partially_refunded', 'refunded'];

/** The tracker token must be this business's order: else a 404. */
export function assertOrderOfBusiness(
  order: { businessId: string },
  businessId: string,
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
  if (DODO_PAID_STATUSES.includes(order.paymentStatus)) {
    throw new BadRequestException('Order is already paid');
  }
  if (order.status === 'cancelled') {
    throw new BadRequestException('This order was cancelled');
  }
}

/** Dodo takes the amount in the smallest currency unit (paise for INR). */
export function toSmallestUnit(amount: number): number {
  return Math.round(amount * 100);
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
  businessId: string;
  orderNumber: string;
  customerInfo: unknown;
  balanceDue: unknown;
  currency?: string | null;
}

/**
 * The Dodo checkout request for an order: what is still due (not the order
 * total, which would overcharge an order that is already partly paid), in
 * the order's currency (CH-1b `onlineChargeOf`), in paise; the guest's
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
    amountInSmallestUnit: toSmallestUnit(charge.amount),
    currency: charge.currency,
    customerName: customerInfo.name || 'Customer',
    customerPhone: customerInfo.phone || '',
    returnUrl: link.returnUrl,
  };
}
