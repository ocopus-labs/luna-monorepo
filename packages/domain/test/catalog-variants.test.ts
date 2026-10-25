// CAT-9: variants in the domain pricing, the old-client mask and the wire level.
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  APP_WIRE_VERSION,
  VARIANTS_MIN_APP_VERSION,
  appWireVersion,
  applyCommand,
  clientSupportsVariants,
  isOrderItemInvalidError,
  maskVariantMenu,
  menuForClient,
  priceSubmittedLines,
  pricedLineMrp,
  reducerContextFrom,
  variantLabel,
  type LocalOrder,
  type OfflineCommand,
  type PricingMenu,
} from '../src';

const here = dirname(fileURLToPath(import.meta.url));

const MENU: PricingMenu = {
  items: [
    {
      id: 'tee',
      name: 'Tee',
      price: 999,
      mrp: 1299,
      variantAxes: [
        { key: 'size', label: 'Size' },
        { key: 'colour', label: 'Colour' },
      ],
      variants: [
        { id: 'v-m-navy', values: { size: 'M', colour: 'Navy' }, sku: 'TEE-NV-M' },
        { id: 'v-xl-navy', values: { colour: 'Navy', size: 'XL' }, price: 1099, mrp: 1399 },
        { id: 'v-s-red', values: { size: 'S', colour: 'Red' }, isAvailable: false },
      ],
    },
    { id: 'cap', name: 'Cap', price: 299 },
  ],
};

function reason(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (e) {
    if (isOrderItemInvalidError(e)) return e.details.reason;
    throw e;
  }
  return undefined;
}

describe('variant pricing (CAT-9)', () => {
  it('prices a variant without its own price at the item price, named by its label', () => {
    const [line] = priceSubmittedLines(MENU, [{ menuItemId: 'tee', variantId: 'v-m-navy', quantity: 2, basePrice: 999 }]);
    expect(line).toMatchObject({
      name: 'Tee · M / Navy',
      basePrice: 999,
      totalPrice: 1998,
      variant: { id: 'v-m-navy', label: 'M / Navy', sku: 'TEE-NV-M' },
    });
  });

  it('prices a variant at its own absolute price', () => {
    const [line] = priceSubmittedLines(MENU, [{ menuItemId: 'tee', variantId: 'v-xl-navy', quantity: 1 }]);
    expect(line!.basePrice).toBe(1099);
    expect(line!.name).toBe('Tee · XL / Navy');
  });

  it('refuses a variant item sold without a variant (old till, R10)', () => {
    expect(reason(() => priceSubmittedLines(MENU, [{ menuItemId: 'tee', quantity: 1, basePrice: 999 }]))).toBe(
      'variant_required',
    );
    // Even offline (allowUnavailable): never at the item price.
    expect(
      reason(() => priceSubmittedLines(MENU, [{ menuItemId: 'tee', quantity: 1 }], { allowUnavailable: true })),
    ).toBe('variant_required');
  });

  it('refuses an unknown variant, and a variant on an item without variants', () => {
    expect(reason(() => priceSubmittedLines(MENU, [{ menuItemId: 'tee', variantId: 'nope', quantity: 1 }]))).toBe(
      'variant_unknown',
    );
    expect(reason(() => priceSubmittedLines(MENU, [{ menuItemId: 'cap', variantId: 'v-m-navy', quantity: 1 }]))).toBe(
      'variant_unknown',
    );
  });

  it('refuses an unavailable variant online, sells it offline', () => {
    expect(reason(() => priceSubmittedLines(MENU, [{ menuItemId: 'tee', variantId: 'v-s-red', quantity: 1 }]))).toBe(
      'variant_unavailable',
    );
    const [line] = priceSubmittedLines(MENU, [{ menuItemId: 'tee', variantId: 'v-s-red', quantity: 1 }], {
      allowUnavailable: true,
    });
    expect(line!.basePrice).toBe(999);
  });

  it('checks the submitted basePrice against the variant price', () => {
    expect(reason(() => priceSubmittedLines(MENU, [{ menuItemId: 'tee', variantId: 'v-xl-navy', quantity: 1, basePrice: 999 }]))).toBe(
      'item_price_changed',
    );
  });

  it("caps a line at its variant's MRP, else the item's", () => {
    const [own, inherited, plain] = priceSubmittedLines(MENU, [
      { menuItemId: 'tee', variantId: 'v-xl-navy', quantity: 1 },
      { menuItemId: 'tee', variantId: 'v-m-navy', quantity: 1 },
      { menuItemId: 'cap', quantity: 1 },
    ]);
    expect(pricedLineMrp(own!)).toBe(1399);
    expect(pricedLineMrp(inherited!)).toBe(1299);
    expect(pricedLineMrp(plain!)).toBeUndefined();
  });

  it('a combo with a component sold by variant is not sellable', () => {
    const menu: PricingMenu = {
      items: [
        ...MENU.items,
        { id: 'meal', name: 'Meal', price: 1200, isCombo: true, comboComponents: [{ menuItemId: 'tee', quantity: 1 }] },
      ],
    };
    expect(reason(() => priceSubmittedLines(menu, [{ menuItemId: 'meal', quantity: 1 }]))).toBe(
      'combo_component_unavailable',
    );
  });

  it('labels values in axis order, then unknown axes', () => {
    expect(variantLabel({ variantAxes: [{ key: 'size' }] }, { id: 'x', values: { colour: 'Red', size: 'L' } })).toBe(
      'L / Red',
    );
    expect(variantLabel({}, { id: 'x' })).toBe('x');
  });

  it('the offline reducer records the variant on the local line', () => {
    const ctx = reducerContextFrom({ revision: 1, items: MENU.items }, null)!;
    const cmd = {
      v: 1,
      id: '0192f3a1-7c00-7abc-8def-c00000000099',
      businessId: 'b',
      deviceId: 'd',
      seq: 1,
      prevHash: '',
      actorUserId: 'u',
      capturedAt: '2026-10-25T09:00:00.000Z',
      clock: { skewMs: 0, highWater: '2026-10-25T09:00:00.000Z' },
      grantId: 'g',
      menuRevision: 1,
      kind: 'order.create',
      dependsOn: [],
      payload: {
        orderType: 'counter',
        items: [{ menuItemId: 'tee', variantId: 'v-xl-navy', quantity: 1, name: 'Tee' }],
        offline: { orderId: '0192f3a1-7c00-7abc-8def-a00000000099', lineIds: ['0192f3a1-7c00-7abc-8def-d00000000099'] },
      },
      sig: 'x',
    } as unknown as OfflineCommand;
    const order = applyCommand({}, cmd, ctx)['0192f3a1-7c00-7abc-8def-a00000000099'] as LocalOrder;
    expect(order.items[0]).toMatchObject({
      variantId: 'v-xl-navy',
      variant: { id: 'v-xl-navy', label: 'XL / Navy' },
      basePrice: 1099,
      name: 'Tee · XL / Navy',
    });
  });
});

describe('old-client masking (CAT-9, §3.6)', () => {
  const menu = {
    revision: 3,
    items: [
      { id: 'tee', name: 'Tee', price: 999, isAvailable: true, variantAxes: [{ key: 'size', label: 'Size' }], variants: [{ id: 'v1', values: { size: 'M' }, sortOrder: 0 }] },
      { id: 'cap', name: 'Cap', price: 299, isAvailable: true },
    ],
  };

  it('reads the wire level from the header (absent / garbage = 1)', () => {
    expect(appWireVersion(undefined)).toBe(1);
    expect(appWireVersion('banana')).toBe(1);
    expect(appWireVersion('2')).toBe(2);
    expect(appWireVersion(['3', '1'])).toBe(3);
    expect(clientSupportsVariants(String(APP_WIRE_VERSION))).toBe(true);
    expect(clientSupportsVariants(undefined)).toBe(false);
    expect(APP_WIRE_VERSION).toBeGreaterThanOrEqual(VARIANTS_MIN_APP_VERSION);
  });

  it('serves variant items unavailable and without variants below the wire level', () => {
    const masked = menuForClient(menu, undefined);
    expect(masked.items[0]).toEqual({ id: 'tee', name: 'Tee', price: 999, isAvailable: false });
    expect(masked.items[1]).toBe(menu.items[1]);
    expect(menuForClient(menu, '2')).toBe(menu);
  });

  it('leaves a menu without variants untouched', () => {
    const plain = { items: [menu.items[1]] };
    expect(maskVariantMenu(plain)).toBe(plain);
  });

  it('the desktop hub sends the same wire level from Rust', () => {
    const rust = readFileSync(resolve(here, '../../../apps/desktop/src-tauri/src/hub/cloud.rs'), 'utf8');
    const m = /pub const APP_WIRE_VERSION: &str = "(\d+)";/.exec(rust);
    expect(m?.[1]).toBe(String(APP_WIRE_VERSION));
  });
});
