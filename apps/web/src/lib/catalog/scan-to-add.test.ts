import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CatalogItem, PolicyClient } from '@ocopus/client-core';

const lookupCode = vi.fn();
vi.mock('@ocopus/client-core', () => ({ lookupCode: (...a: unknown[]) => lookupCode(...a) }));

const { afterCreateOf, findCodeOwner, newItemHref, otherOwner, scanDestination } =
  await import('./scan-to-add');

const BASE = '/retail/threads/menu';
const tee = { id: 'tee-1', name: 'Plain tee' } as CatalogItem;
const client = {} as PolicyClient;

describe('scan to add: where a code leads', () => {
  it('opens the item that already carries the code', () => {
    const to = scanDestination(BASE, '8901', { item: tee, variantId: null }, false);
    expect(to).toMatchObject({ kind: 'open', href: `${BASE}/items/tee-1` });
  });

  it('opens the item with the variant picked out for a variant code', () => {
    const to = scanDestination(BASE, '8901', { item: tee, variantId: 'v 2' }, true);
    expect(to.href).toBe(`${BASE}/items/tee-1?variant=v%202`);
  });

  it('starts a new item with the code on it when nothing has it', () => {
    expect(scanDestination(BASE, '4006381333931', null, false)).toEqual({
      kind: 'new',
      href: `${BASE}/items/new?barcode=4006381333931`,
    });
  });

  it('comes back to scan the next one in keep-scanning mode', () => {
    expect(scanDestination(BASE, 'TAG 42', null, true).href).toBe(
      `${BASE}/items/new?barcode=TAG+42&then=scan`,
    );
    expect(newItemHref(BASE, 'X1', 'pos')).toBe(`${BASE}/items/new?barcode=X1&then=pos`);
  });

  it('reads only the known after-save destinations', () => {
    expect(afterCreateOf('scan')).toBe('scan');
    expect(afterCreateOf('pos')).toBe('pos');
    expect(afterCreateOf('https://evil.example')).toBeNull();
    expect(afterCreateOf(null)).toBeNull();
  });
});

describe('scan to add: the lookup', () => {
  beforeEach(() => lookupCode.mockReset());

  it('asks the business lookup with the trimmed code', async () => {
    lookupCode.mockResolvedValue({ item: tee, variantId: 'v1' });
    await expect(findCodeOwner(client, 'b1', ' 8901 ')).resolves.toEqual({
      item: tee,
      variantId: 'v1',
    });
    expect(lookupCode).toHaveBeenCalledWith(client, 'b1', '8901');
  });

  it('asks nothing for a blank code', async () => {
    await expect(findCodeOwner(client, 'b1', '  ')).resolves.toBeNull();
    expect(lookupCode).not.toHaveBeenCalled();
  });

  it('treats a code on the item being edited as no clash', () => {
    expect(otherOwner({ item: tee, variantId: 'v1' }, 'tee-1')).toBeNull();
    expect(otherOwner({ item: tee, variantId: null }, 'other')).toMatchObject({ item: tee });
    expect(otherOwner({ item: tee, variantId: null }, null)).toMatchObject({ item: tee });
    expect(otherOwner(null, 'tee-1')).toBeNull();
  });
});

describe('scan to add: a code-taken 409', () => {
  it('names the field the API reports, else barcode unless it is the SKU', async () => {
    const { codeTakenField } = await import('./scan-to-add');
    const taken = (details?: unknown) => ({ status: 409, code: 'CATALOG_CODE_TAKEN', details });
    expect(codeTakenField(taken({ field: 'sku' }))).toBe('sku');
    expect(codeTakenField(taken({ codes: ['SKU-1'] }), 'SKU-1')).toBe('sku');
    expect(codeTakenField(taken({ codes: ['890'] }), 'SKU-1')).toBe('barcode');
    expect(codeTakenField(taken())).toBe('barcode');
    expect(codeTakenField({ status: 409, code: 'CATALOG_VERSION_CONFLICT' })).toBeNull();
  });
});
