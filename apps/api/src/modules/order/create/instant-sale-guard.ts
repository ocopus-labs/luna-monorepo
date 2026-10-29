// CH-10: OrderService.assertInstantSaleAllowed, unchanged, its conditions named.
import { BadRequestException } from '@nestjs/common';
import { settlesAtCreate } from '@ocopus/domain';
import type { CreateOrderDto } from '../dto';
import type { CreateOrderOptions } from '../interfaces/order-service.interface';

function refusal(message: string): BadRequestException {
  return new BadRequestException({
    code: 'INSTANT_SALE_NOT_AVAILABLE',
    message,
  });
}

/** Rung up at the till itself: not an app, online or appointment order. */
function tillSale(dto: CreateOrderDto, options?: CreateOrderOptions): boolean {
  if (dto.orderSource && dto.orderSource !== 'pos') return false;
  return !options?.orderSource && !options?.appointmentId;
}

/**
 * ORD-3: an instant sale (`settle`) is a till order of a `direct`-flow type
 * (counter): a kitchen order is paid through its own payment, an app order
 * is paid to the app, and an appointment's checkout bills its own way.
 */
export function assertInstantSaleAllowed(
  dto: CreateOrderDto,
  options?: CreateOrderOptions,
): void {
  if (!settlesAtCreate(dto.orderType)) {
    throw refusal(
      'Only counter sales are paid as they are rung up. Send the order, then take the payment.',
    );
  }
  if (!tillSale(dto, options)) {
    throw refusal('Only a till sale is paid as it is rung up.');
  }
}
