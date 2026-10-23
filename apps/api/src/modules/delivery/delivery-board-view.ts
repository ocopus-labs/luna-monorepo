import {
  isPayAtDoorMethod,
  isTerminalDeliveryStatus,
  maskPhoneLast4,
} from '@ocopus/domain';
import { ConflictException } from '@nestjs/common';
import { seesFullGuestContact } from 'src/lib/tables/reservation-contact';
import type {
  DeliveryBoardItemDto,
  DeliveryBoardResponseDto,
} from './dto/delivery-board.dto';

/** `+91 98765 43210` → `3210`; null when there is no usable number. */
function lastFour(phone: string | null | undefined): string | null {
  if (typeof phone !== 'string') return null;
  const digits = phone.replace(/\D/g, '');
  return digits.length >= 4 ? digits.slice(-4) : null;
}

/**
 * QA-6 P1-2: the cash STAFF may see on a board row: what the rider collects
 * at the door (QA-5, "Collect ₹540"), only on an open delivery that can go
 * out, paid at the door, with something still due. Anything else is null,
 * so STAFF never read an order's balance (staff-sees-only-accessible).
 */
export function staffCollectAmount(item: DeliveryBoardItemDto): string | null {
  if (isTerminalDeliveryStatus(item.status)) return null;
  if (item.needsAction || item.dispatchBlock !== null) return null;
  if (!isPayAtDoorMethod(item.order.paymentMethod)) return null;
  const due = Number(item.order.balanceDue ?? 0);
  // The same half-paisa threshold as deliveryDispatchBlock (@ocopus/domain).
  return Number.isFinite(due) && due > 0.004 ? item.order.balanceDue : null;
}

/**
 * One board row as the caller's role may read it (QA-6 P1-2, the CX13
 * booking-contact rule):
 *
 * - MANAGER+ (`seesFullGuestContact`): everything, as before.
 * - STAFF and anyone else (unknown roles fail closed): the guest's phone as
 *   its last four digits (`customerPhoneMasked`, `customerPhone` null); no
 *   exact pin (`location` null, `pinHidden` says one exists: the rider link
 *   carries it); no delivery fee or its GST; the order's balance only as
 *   the cash to collect ({@link staffCollectAmount}); no tracking token;
 *   no rider point once the delivery ended (it marks the guest's door).
 *
 * Every caller gets `customerPhoneMasked` and `pinHidden`. Apply at every
 * staff exit of a board row: the HTTP routes and the assistant's tools.
 * The `delivery.updated` socket event carries ids only, so it needs no
 * split.
 */
export function presentDeliveryBoardItem(
  item: DeliveryBoardItemDto,
  role: string | null | undefined,
): DeliveryBoardItemDto {
  const customerPhoneMasked = maskPhoneLast4(lastFour(item.customerPhone));
  if (seesFullGuestContact(role)) {
    return { ...item, customerPhoneMasked, pinHidden: false };
  }
  return {
    ...item,
    order: { ...item.order, balanceDue: staffCollectAmount(item) },
    customerPhone: null,
    customerPhoneMasked,
    location: null,
    pinHidden: item.location !== null,
    deliveryFee: null,
    feeTax: null,
    trackingToken: null,
    trackingExpiresAt: null,
    // The rider's last fix on an ended delivery is usually the guest's door.
    riderLocation: isTerminalDeliveryStatus(item.status)
      ? null
      : item.riderLocation,
  };
}

/** {@link presentDeliveryBoardItem} over the whole board. */
export function presentDeliveryBoard(
  board: DeliveryBoardResponseDto,
  role: string | null | undefined,
): DeliveryBoardResponseDto {
  return {
    deliveries: board.deliveries.map((d) => presentDeliveryBoardItem(d, role)),
    recent: board.recent.map((d) => presentDeliveryBoardItem(d, role)),
  };
}

/**
 * QA-6: a STAFF route's dispatch-block 409 without the order's balance
 * (`DELIVERY_AWAITING_ONLINE_PAYMENT` carries it for the MANAGER+ "switch to
 * cash on delivery" step, which STAFF can't take). Anything else passes.
 */
export async function withoutStaffBalance<T>(
  role: string | null | undefined,
  run: () => Promise<T>,
): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (seesFullGuestContact(role) || !(err instanceof ConflictException)) {
      throw err;
    }
    const body = err.getResponse() as { code?: unknown; message?: unknown };
    if (body?.code !== 'DELIVERY_AWAITING_ONLINE_PAYMENT') throw err;
    throw new ConflictException({
      code: body.code,
      message: body.message,
      details: { canConvert: false },
    });
  }
}
