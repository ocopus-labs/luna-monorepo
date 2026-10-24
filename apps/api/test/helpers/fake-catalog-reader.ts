import {
  emptyMenuResponse,
  menuResponseOf,
  type CatalogReader,
  type ItemsPageQuery,
} from 'src/modules/catalog';
import type { MenuItem, MenuResponse } from 'src/modules/menu/interfaces';

/** The stored blob a unit spec keeps (what its `catalogHead.findFirst` mock returns). */
interface StoredHead {
  categories: unknown;
  revision?: number | null;
  menuVersion?: unknown;
  lastPublished?: Date | string | null;
}

/**
 * A `CatalogReader` for MenuService unit specs (CAT-4) that serves the
 * spec's stored blob as an assembled menu (`menuResponseOf(blob)`). The
 * rows path itself is covered by `catalog-reader.spec.ts` and the
 * `catalog-reads` e2e on pos_test. `itemsPage` pages the blob's items the
 * way the real statement does.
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

  /** The queries `itemsPage` was asked (limit/offset/filters as sent). */
  readonly pageQueries: ItemsPageQuery[] = [];

  /**
   * One page of the stored blob's items, filtered and ordered as the real
   * statement does (name/description/barcode substring, category,
   * availability; `sortOrder` then stored order).
   */
  async itemsPage(
    _businessId: string,
    query: ItemsPageQuery & { pattern?: string },
  ): Promise<{ items: MenuItem[]; total: number }> {
    this.calls.push('itemsPage');
    this.pageQueries.push(query);
    const needle =
      query.pattern === undefined
        ? undefined
        : query.pattern
            .slice(1, -1)
            .replace(/\\([\\%_])/g, '$1')
            .toLowerCase();
    const matched = (await this.read()).items
      .map((item, ord) => ({ item, ord }))
      .filter(({ item }) => {
        if (
          needle !== undefined &&
          ![item.name, item.description, item.barcode].some((v) =>
            String(v ?? '')
              .toLowerCase()
              .includes(needle),
          )
        )
          return false;
        if (
          query.categoryId !== undefined &&
          item.categoryId !== query.categoryId
        )
          return false;
        if (query.isAvailable === true && item.isAvailable === false)
          return false;
        if (query.isAvailable === false && item.isAvailable !== false)
          return false;
        return true;
      })
      .sort(
        (a, b) =>
          (a.item.sortOrder ?? 0) - (b.item.sortOrder ?? 0) || a.ord - b.ord,
      )
      .map(({ item }) => item);
    return {
      items: matched.slice(query.offset, query.offset + query.limit),
      total: matched.length,
    };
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
