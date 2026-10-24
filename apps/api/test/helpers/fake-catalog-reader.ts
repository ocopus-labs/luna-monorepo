import {
  emptyMenuResponse,
  menuResponseOf,
  type CatalogReader,
} from 'src/modules/catalog';
import type { MenuItem, MenuResponse } from 'src/modules/menu/interfaces';

/** The stored head row a unit spec keeps (what `menuItem.findFirst` returns). */
interface StoredHead {
  categories: unknown;
  revision?: number | null;
  menuVersion?: unknown;
  lastPublished?: Date | string | null;
}

/**
 * A `CatalogReader` for MenuService unit specs (CAT-4) that serves the
 * spec's stored blob the way the real reader serves a business whose rows
 * are stale: `menuResponseOf(compat copy)`, i.e. exactly the pre-CAT-4
 * `getMenu`. The rows path itself is covered by `catalog-reader.spec.ts`
 * and the `catalog-reads` e2e on pos_test. `itemsPage` answers null, so
 * `getItems` takes its compat-copy query (which these specs mock).
 */
export class FakeCatalogReader implements Pick<
  CatalogReader,
  'menu' | 'pricingMenu' | 'items' | 'itemByCode' | 'itemsPage' | 'categories'
> {
  readonly calls: string[] = [];

  constructor(
    private readonly load: () =>
      StoredHead | null | undefined | Promise<StoredHead | null | undefined>,
  ) {}

  async menu(): Promise<MenuResponse> {
    this.calls.push('menu');
    return this.read();
  }

  async pricingMenu(): Promise<MenuResponse> {
    this.calls.push('pricingMenu');
    return this.read();
  }

  async items(): Promise<MenuResponse> {
    this.calls.push('items');
    return this.read();
  }

  async itemByCode(
    _businessId: string,
    kind: 'barcode' | 'sku',
    code: string,
  ): Promise<MenuItem | undefined> {
    this.calls.push('itemByCode');
    return (await this.read()).items.find((i) => i[kind] === code);
  }

  itemsPage(): Promise<null> {
    this.calls.push('itemsPage');
    return Promise.resolve(null);
  }

  async categories() {
    this.calls.push('categories');
    return (await this.read()).categories;
  }

  private async read(): Promise<MenuResponse> {
    const row = await this.load();
    if (!row) return emptyMenuResponse();
    const lastPublished =
      row.lastPublished instanceof Date
        ? row.lastPublished.toISOString()
        : (row.lastPublished ?? undefined);
    return menuResponseOf(row.categories, {
      revision: Number(row.revision ?? 0),
      menuVersion: Number(row.menuVersion ?? 1),
      ...(lastPublished && { lastPublished }),
    });
  }
}
