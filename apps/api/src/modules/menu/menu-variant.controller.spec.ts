import { BUSINESS_ROLES_KEY } from 'src/lib/common/decorators/business-roles.decorator';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import {
  MenuVariantController,
  VARIANT_STOCK_READERS,
} from './menu-variant.controller';

/**
 * UI-0: variant on-hand (quantities, no cost) is read by every member of the
 * outlet, STAFF and the accountant included; variant writes stay MANAGER+.
 */
describe('MenuVariantController roles', () => {
  const proto = MenuVariantController.prototype as unknown as Record<
    string,
    object
  >;
  const roles = (name: string) =>
    Reflect.getMetadata(BUSINESS_ROLES_KEY, proto[name]) as string[];

  it('variant stock: owners, managers, staff and the accountant', () => {
    expect(roles('variantStock')).toEqual([...VARIANT_STOCK_READERS]);
    expect(roles('variantStock')).toEqual(
      expect.arrayContaining([
        USER_ROLES.RESTAURANT_OWNER,
        USER_ROLES.MANAGER,
        USER_ROLES.STAFF,
        USER_ROLES.ACCOUNTANT,
      ]),
    );
  });

  it('UI-4b stock summary and item sales: the variant stock readers', () => {
    expect(roles('stockSummary')).toEqual([...VARIANT_STOCK_READERS]);
    expect(roles('itemSales')).toEqual([...VARIANT_STOCK_READERS]);
  });

  it('every variant write stays MANAGER+', () => {
    const reads = new Set([
      'constructor',
      'variantStock',
      'stockSummary',
      'itemSales',
    ]);
    const writes = Object.getOwnPropertyNames(MenuVariantController.prototype)
      .filter((n) => !reads.has(n))
      .filter((n) => Reflect.getMetadata(BUSINESS_ROLES_KEY, proto[n]));
    expect(writes.length).toBeGreaterThan(0);
    for (const n of writes) {
      expect(roles(n)).not.toContain(USER_ROLES.STAFF);
      expect(roles(n)).not.toContain(USER_ROLES.ACCOUNTANT);
    }
  });
});
