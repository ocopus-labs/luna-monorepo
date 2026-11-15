import { stockMenuItemsFor } from './create-commit';

/**
 * ML-5 (review round 3): an offline command's lines may be priced from an
 * older revision's copy of an item since shared with all locations. That
 * copy must never reach stock consumption as an already-read ("known")
 * item, or consumption would find no recipe for it and skip the alias to
 * the brand item's stock links. Only a plain online create hands its
 * pricing menu over.
 */
describe('ML-5 stockMenuItemsFor', () => {
  const items = [{ id: 'x' }];

  it('hands the pricing menu over for a plain online create', () => {
    expect(stockMenuItemsFor({ lenient: false }, items)).toEqual({
      stockMenuItems: items,
    });
  });

  it('never for an offline command, captured offline or online', () => {
    expect(
      stockMenuItemsFor({ lenient: true, offline: { online: false } }, items),
    ).toEqual({});
    expect(
      stockMenuItemsFor({ lenient: false, offline: { online: true } }, items),
    ).toEqual({});
  });

  it('never for a lenient create', () => {
    expect(stockMenuItemsFor({ lenient: true }, items)).toEqual({});
  });
});
