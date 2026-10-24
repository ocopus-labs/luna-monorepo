// TAX-2: guest (QR / online) carts on a tax-inclusive business pay the menu
// price, with the GST inside; a line above its MRP is refused like on POS.
import { BadRequestException, Logger } from '@nestjs/common';
import {
  priceOrder,
  toPricingLines,
} from 'src/modules/tax/utils/order-pricing';
import type { OrderItem } from 'src/modules/order/interfaces';
import { applyCartTax, resolveCartItems } from './customer-cart-pricing';

const logger = new Logger('test');
const deps = (settings: Record<string, unknown>) => ({
  logger,
  taxService: {
    getSettings: jest.fn(() => Promise.resolve(settings)),
  } as never,
});
const GST_INCL = {
  enabled: true,
  regime: 'gst_india',
  regionCode: '29',
  defaultTaxRate: 5,
  pricesIncludeTax: true,
  itemPriceInclusion: { 'm-fee': false },
};

const MENU = {
  categories: [{ id: 'c-1', requiresKitchen: false }],
  items: [
    {
      id: 'm-tee',
      name: 'Cotton tee',
      price: 999,
      mrp: 999,
      categoryId: 'c-1',
      isAvailable: true,
      taxCode: '6109',
      customTaxRate: 5,
    },
    {
      id: 'm-fee',
      name: 'Packing',
      price: 20,
      categoryId: 'c-1',
      isAvailable: true,
      customTaxRate: 18,
    },
    {
      id: 'm-over',
      name: 'Jeans',
      price: 2000,
      mrp: 1999,
      categoryId: 'c-1',
      isAvailable: true,
      taxCode: '6203',
      customTaxRate: 5,
    },
  ],
} as never;

const cartLine = (menuItemId: string, basePrice: number, quantity = 1) => ({
  menuItemId,
  name: menuItemId,
  quantity,
  basePrice,
});

describe('guest cart on a tax-inclusive business (TAX-2)', () => {
  it('stamps pricesIncludeTax and the per-item exception; the guest pays the menu price', async () => {
    const { orderItems, menuItemMap } = resolveCartItems(MENU, [
      cartLine('m-tee', 999, 2),
      cartLine('m-fee', 20),
    ]);
    const ctx = await applyCartTax(
      deps(GST_INCL),
      { id: 'b-1', settings: {} },
      orderItems,
      menuItemMap,
      new Date('2026-10-24T06:00:00Z'),
    );
    expect(ctx.pricesIncludeTax).toBe(true);
    expect(orderItems.map((i: OrderItem) => i.taxInclusive)).toEqual([
      true,
      false,
    ]);
    const p = priceOrder({ lines: toPricingLines(orderItems), tax: ctx });
    expect(p.total).toBe(1998 + 23.6);
    expect(p.taxIncluded).toBe(95.14);
  });

  it('refuses a tag-priced line above its MRP', async () => {
    const { orderItems, menuItemMap } = resolveCartItems(MENU, [
      cartLine('m-over', 2000),
    ]);
    const err = await applyCartTax(
      deps(GST_INCL),
      { id: 'b-1', settings: {} },
      orderItems,
      menuItemMap,
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect((err as BadRequestException).getResponse()).toMatchObject({
      code: 'ORDER_ITEM_INVALID',
      details: { reason: 'price_above_mrp', mrp: 1999, unitPrice: 2000 },
    });
  });

  it('a tax-exclusive business is never refused for the MRP', async () => {
    const { orderItems, menuItemMap } = resolveCartItems(MENU, [
      cartLine('m-over', 2000),
    ]);
    const ctx = await applyCartTax(
      deps({ ...GST_INCL, pricesIncludeTax: false }),
      { id: 'b-1', settings: {} },
      orderItems,
      menuItemMap,
    );
    expect(ctx.pricesIncludeTax).toBeUndefined();
  });
});
