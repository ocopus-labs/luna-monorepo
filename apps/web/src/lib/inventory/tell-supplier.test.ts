import { describe, expect, it } from 'vitest';
import { TELL_PARAM, withoutTellParam } from './tell-supplier';

/** CQ-17b: a reload after the step is used or dismissed doesn't reopen it. */
describe('withoutTellParam', () => {
  it('drops ?tell=1 and keeps the path, other params and hash', () => {
    expect(
      withoutTellParam(new URL('https://app.test/r/s/inventory/purchase-orders/po1?tell=1')),
    ).toBe('/r/s/inventory/purchase-orders/po1');
    expect(
      withoutTellParam(new URL('https://app.test/r/s/inventory/purchase-orders/po1?a=2&tell=1#x')),
    ).toBe('/r/s/inventory/purchase-orders/po1?a=2#x');
  });

  it('reads the same flag the form sets', () => {
    const url = new URL(`https://app.test/po/1?${TELL_PARAM}=1`);
    expect(withoutTellParam(url)).toBe('/po/1');
  });

  it('is null when there is nothing to replace', () => {
    expect(withoutTellParam(new URL('https://app.test/r/s/inventory/purchase-orders/po1'))).toBe(
      null,
    );
  });
});
