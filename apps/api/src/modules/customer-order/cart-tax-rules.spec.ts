// TAX-1: QR and online orders price through `applyCartTax`; it stamps the
// context with the regime's rate-rule set and the moment the guest ordered,
// so the apparel slab applies (and every re-price reads the same rules).
import { Logger } from '@nestjs/common';
import {
  priceOrder,
  toPricingLines,
} from 'src/modules/tax/utils/order-pricing';
import type { OrderItem } from 'src/modules/order/interfaces';
import { applyCartTax } from './customer-cart-pricing';

const logger = new Logger('test');
const deps = (settings: Record<string, unknown> | Error) => ({
  logger,
  taxService: {
    getSettings: jest.fn(() =>
      settings instanceof Error
        ? Promise.reject(settings)
        : Promise.resolve(settings),
    ),
  } as never,
});
const GST = {
  enabled: true,
  regime: 'gst_india',
  regionCode: '29',
  defaultTaxRate: 5,
};

const item = (over: Partial<OrderItem>): OrderItem => ({
  id: 'l1',
  menuItemId: 'm-jacket',
  name: 'Wool jacket',
  quantity: 1,
  basePrice: 3200,
  totalPrice: 3200,
  status: 'pending',
  ...over,
});

const menu = new Map([
  ['m-jacket', { id: 'm-jacket', taxCode: '6201', customTaxRate: 5 }],
]) as never;

describe('applyCartTax (TAX-1)', () => {
  it('stamps a GST context with the rule set and the order time', async () => {
    const items = [item({})];
    const at = new Date('2026-10-24T06:00:00Z');
    const ctx = await applyCartTax(
      deps(GST),
      { id: 'b-1', settings: {} },
      items,
      menu,
      at,
    );
    expect(ctx.taxRules).toEqual({
      set: 'in-gst',
      version: 1,
      supplyAt: '2026-10-24T06:00:00.000Z',
    });
    expect(items[0]).toMatchObject({ taxRate: 5, taxCode: '6201' });
    const pricing = priceOrder({ lines: toPricingLines(items), tax: ctx });
    expect(pricing.taxAmount).toBe(576);
    expect(pricing.taxBreakdown.items[0].taxRule).toBe('in-apparel-62-gt');
  });

  it('defaults the order time to now', async () => {
    const before = Date.now();
    const ctx = await applyCartTax(
      deps(GST),
      { id: 'b-1', settings: {} },
      [item({})],
      menu,
    );
    expect(new Date(ctx.taxRules.supplyAt).getTime()).toBeGreaterThanOrEqual(
      before,
    );
  });

  it('a flat-rate business (tax settings off or unreadable) is not stamped', async () => {
    jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
    for (const s of [{ ...GST, enabled: false }, new Error('down')]) {
      const ctx = await applyCartTax(
        deps(s),
        { id: 'b-1', settings: { taxRate: 5 } },
        [item({})],
        menu,
      );
      expect(ctx).toEqual({ mode: 'flat' });
    }
  });
});
