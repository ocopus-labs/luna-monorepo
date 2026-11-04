import { describe, expect, it } from 'vitest';
import type { PosItem, PosMenu } from '@ocopus/client-core';
import { addProductHref, looksLikeCode, pendingTillScanOf, resolveTillScan } from './scan-to-add';

const tee = {
  id: 'tee',
  name: 'Plain tee',
  barcode: '4006381333931',
  variants: [],
} as unknown as PosItem;
const menu = {
  items: [tee],
  byId: new Map([[tee.id, tee]]),
} as unknown as PosMenu;

describe('till: back from adding a product', () => {
  it('reads ?scan=&item= once from the address', () => {
    expect(pendingTillScanOf(new URLSearchParams('scan=4006381333931&item=tee'))).toEqual({
      code: '4006381333931',
      itemId: 'tee',
    });
    expect(pendingTillScanOf(new URLSearchParams('table=t1'))).toBeNull();
  });

  it('finds the product by its id when its code changed before saving', () => {
    expect(resolveTillScan(menu, { code: 'NOT-ON-MENU', itemId: 'tee' })).toEqual({
      item: tee,
      variantId: null,
    });
    expect(resolveTillScan(menu, { code: 'NOT-ON-MENU', itemId: 'gone' })).toBeNull();
  });

  it('sends a manager to the new-item page with the code, coming back to the till', () => {
    expect(addProductHref('/retail/threads', ' 890 ')).toBe(
      '/retail/threads/menu/items/new?barcode=890&then=pos',
    );
  });

  it('treats a typed search as a code only when it looks like one', () => {
    expect(looksLikeCode('4006381333931')).toBe(true);
    expect(looksLikeCode('DJ24-NAVY-M')).toBe(true);
    expect(looksLikeCode('denim jacket')).toBe(false);
    expect(looksLikeCode('kurta')).toBe(false);
    expect(looksLikeCode('12')).toBe(false);
  });
});
