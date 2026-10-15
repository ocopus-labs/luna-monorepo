import { BadRequestException } from '@nestjs/common';
import {
  isOrderItemInvalidError,
  resolveLineModifiers as domainResolveLineModifiers,
  type ModifierMenuGroup,
  type ModifierMenuItem,
  type OrderItemInvalidDetails,
  type ResolvedModifiers,
  type SubmittedModifiers,
} from '@ocopus/domain';

/**
 * The order-item modifier contract (docs/frontend/prd/_inputs/
 * order-item-contract.md) lives in `@ocopus/domain` since OFF-03a, so the
 * devices resolve carts exactly as the server does. This file keeps the API's
 * HTTP shape: a contract violation is a 400 `ORDER_ITEM_INVALID` with
 * `details` naming the line, the option or group, and a `reason`.
 */

export type {
  MenuOption,
  ModifierMenuGroup,
  ModifierMenuItem,
  SubmittedModifiers,
  ResolvedOption,
  ResolvedModifiers,
  OrderItemInvalidReason,
  OrderItemInvalidDetails,
} from '@ocopus/domain';
export { groupSelectionBounds } from '@ocopus/domain';

/** The one 400 every cart-contract violation throws. */
export function orderItemInvalid(
  message: string,
  details: OrderItemInvalidDetails,
): BadRequestException {
  return new BadRequestException({
    code: 'ORDER_ITEM_INVALID',
    message,
    details,
  });
}

/** Run a domain pricing call, turning its contract errors into the 400. */
export function asHttpOrderItemErrors<T>(run: () => T): T {
  try {
    return run();
  } catch (error) {
    if (isOrderItemInvalidError(error)) {
      throw orderItemInvalid(error.message, error.details);
    }
    throw error;
  }
}

/**
 * Resolve a line's submitted modifiers against the menu (see
 * `@ocopus/domain` `resolveLineModifiers`); a violation is a 400
 * `ORDER_ITEM_INVALID`.
 */
export function resolveLineModifiers(
  menuItem: ModifierMenuItem,
  menuGroups: ReadonlyArray<ModifierMenuGroup> | null | undefined,
  submitted: SubmittedModifiers | null | undefined,
  lineIndex?: number,
  invoicingDoneWork = false,
): { modifiers?: ResolvedModifiers; unitPrice: number } {
  return asHttpOrderItemErrors(() =>
    domainResolveLineModifiers(
      menuItem,
      menuGroups,
      submitted,
      lineIndex,
      invoicingDoneWork,
    ),
  );
}
