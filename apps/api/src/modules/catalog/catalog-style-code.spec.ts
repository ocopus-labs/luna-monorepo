import { ConflictException } from '@nestjs/common';
import {
  assertStyleCodeFree,
  normaliseStyleCode,
  styleCodeOwner,
} from './catalog-style-code';

/** CQ-29: one style code per product of a catalog, checked by every writer. */

const items = [
  { id: 'a', name: 'Festive kurti', styleCode: 'MFFK01' },
  { id: 'b', name: 'Linen shirt', styleCode: 'LS 24' },
  { id: 'c', name: 'Plain tee' },
];

function refusal(fn: () => void) {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(ConflictException);
    return (e as ConflictException).getResponse() as {
      code: string;
      message: string;
      details: Record<string, unknown>;
    };
  }
  throw new Error('expected a 409');
}

describe('style codes (CQ-29)', () => {
  it('compare without case or spaces', () => {
    expect(normaliseStyleCode(' mf fk01 ')).toBe('mffk01');
    expect(normaliseStyleCode(null)).toBe('');
    expect(styleCodeOwner(items, 'x', 'ls24')?.id).toBe('b');
    expect(styleCodeOwner(items, 'x', ' Mffk 01')?.id).toBe('a');
    expect(styleCodeOwner(items, 'x', '   ')).toBeUndefined();
  });

  it('refuses another item’s code with 409 CATALOG_STYLE_CODE_TAKEN naming it and the fix', () => {
    const body = refusal(() => assertStyleCodeFree(items, 'new', 'mffk01'));
    expect(body.code).toBe('CATALOG_STYLE_CODE_TAKEN');
    expect(body.details).toEqual({
      field: 'styleCode',
      code: 'mffk01',
      item: 'Festive kurti',
    });
    expect(body.message).toMatch(/next time you edit it/);
  });

  it('lets an item keep its own code, and an unchanged duplicate through', () => {
    expect(() =>
      assertStyleCodeFree(items, 'a', 'MFFK01', 'MFFK01'),
    ).not.toThrow();
    expect(() => assertStyleCodeFree(items, 'a', 'mffk 01')).not.toThrow();
    // Two items already sharing a code: the second saves unchanged.
    const dup = [
      ...items,
      { id: 'd', name: 'Kurti copy', styleCode: 'MFFK01' },
    ];
    expect(() =>
      assertStyleCodeFree(dup, 'd', 'MFFK01', 'mffk01'),
    ).not.toThrow();
    // …but moving to another taken code is refused.
    expect(
      refusal(() => assertStyleCodeFree(dup, 'd', 'LS24', 'MFFK01')).code,
    ).toBe('CATALOG_STYLE_CODE_TAKEN');
  });

  it('a blank code is never a clash', () => {
    expect(() => assertStyleCodeFree(items, 'new', '')).not.toThrow();
    expect(() => assertStyleCodeFree(items, 'new', null)).not.toThrow();
  });
});
