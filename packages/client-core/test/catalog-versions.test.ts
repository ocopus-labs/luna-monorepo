import { ApiError } from '@ocopus/contract';
import { describe, expect, it } from 'vitest';
import {
  categoryDraft,
  conflictVersion,
  isCatalogVersionConflict,
  parseCatalogCategory,
  parseCatalogItem,
  parseModifierGroup,
  parseQuickGroups,
  withExpectedVersion,
} from '../src';

/** CAT-3: row versions on the wire, `expectedVersion` on edits, the 409. */
describe('catalog row versions (CAT-3)', () => {
  it('parses a positive integer version on items, categories and groups', () => {
    expect(parseCatalogItem({ id: 'i1', name: 'Tea', price: 20, version: 3 }).version).toBe(3);
    expect(parseCatalogItem({ id: 'i1', name: 'Tea', price: 20 })).not.toHaveProperty('version');
    expect(parseCatalogItem({ id: 'i1', version: '3' })).not.toHaveProperty('version');
    expect(parseCatalogCategory({ id: 'c1', version: 2 }).version).toBe(2);
    expect(parseModifierGroup({ id: 'g1', version: 5 }).version).toBe(5);
    expect(parseQuickGroups({ groups: [{ id: 'q1', version: 1 }] })[0].version).toBe(1);
  });

  it('sends the version the editor opened, unless there is nothing to save', () => {
    expect(withExpectedVersion({ price: 10 }, 4)).toEqual({ price: 10, expectedVersion: 4 });
    expect(withExpectedVersion({ price: 10 }, undefined)).toEqual({ price: 10 });
    expect(withExpectedVersion({ price: 10 }, null)).toEqual({ price: 10 });
    expect(withExpectedVersion({}, 4)).toEqual({});
  });

  it('recognises the conflict and reads the current version from it', () => {
    const conflict = new ApiError({
      status: 409,
      message: 'This was changed by someone else',
      code: 'CATALOG_VERSION_CONFLICT',
      details: { kind: 'item', id: 'i1', currentVersion: 6 },
    });
    expect(isCatalogVersionConflict(conflict)).toBe(true);
    expect(conflictVersion(conflict)).toBe(6);
    const barcode = new ApiError({ status: 409, message: 'Barcode used' });
    expect(isCatalogVersionConflict(barcode)).toBe(false);
    expect(conflictVersion(barcode)).toBeNull();
    expect(
      conflictVersion(
        new ApiError({ status: 409, message: 'x', code: 'CATALOG_VERSION_CONFLICT' }),
      ),
    ).toBeNull();
  });

  it('a new category takes the business type kitchen default', () => {
    expect(categoryDraft(null).requiresKitchen).toBe(true);
    expect(categoryDraft(null, { requiresKitchen: false }).requiresKitchen).toBe(false);
    const existing = parseCatalogCategory({ id: 'c1', requiresKitchen: true });
    expect(categoryDraft(existing, { requiresKitchen: false }).requiresKitchen).toBe(true);
  });
});
