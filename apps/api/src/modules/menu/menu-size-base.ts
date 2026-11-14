import { BadRequestException } from '@nestjs/common';
import { sizesMissingBase } from '@ocopus/domain';

/**
 * CQ-1: an item's sizes are extras on top of its price and never below 0
 * (`MenuItemModifierDto.price`), so one of them must have an extra of 0:
 * the size that costs the item's price. Without it no size bills what the
 * tile's "from" price says, and the owner has no way to make a size cheaper
 * than the base (a typed "-150" once became +150). Refused on every item
 * write that sends sizes: the business menu, the brand catalog (franchise
 * HQ) and the assistant all save items through `MenuService`.
 *
 * An item saved before this rule keeps working until its sizes are edited.
 */
export function assertSizesHaveBase(
  sizes: readonly { readonly price?: unknown }[] | null | undefined,
): void {
  if (!sizesMissingBase(sizes)) return;
  throw new BadRequestException({
    code: 'MENU_SIZE_BASE_MISSING',
    message:
      "One size must cost the item's price, with an extra price of 0. Set the cheapest size's extra price to 0 and make the item's price that size's price, or enter a full price for each size.",
  });
}
