import type { PrismaService } from 'src/modules/prisma';
import type { MenuData } from 'src/modules/menu';
import { NO_CATALOG_CHANGE, CatalogRepository } from './catalog.repository';
import { catalogReadSource, countCatalogItems } from './catalog-reader';
import type { RawDb } from './catalog-rows.store';

/** What the seed did for one business. */
export type CatalogSeedOutcome =
  | { status: 'skipped'; items: number }
  | { status: 'seeded'; categories: number; items: number; revision: number };

/**
 * The demo seed's menu for one business (CAT-6, `prisma/seed.ts`): written
 * through the `CatalogRepository` like any catalog write, so the rows, the
 * compat copy, the revision, the change feed and the price book agree
 * (rows first, the copy regenerated from them). A business whose catalog
 * already has live items is left alone (idempotent); a business without a
 * head gets one. Then the menu is published (`menu_version` 1.0,
 * `last_published` now), as the seed always did.
 *
 * `prisma` is a plain client (the seed runs outside Nest): the repository
 * only uses `$transaction` and raw statements on it.
 */
export async function seedCatalogMenu(
  prisma: RawDb & {
    $transaction: PrismaService['$transaction'];
  },
  businessId: string,
  build: () => Pick<MenuData, 'categories' | 'items'>,
): Promise<CatalogSeedOutcome> {
  const existing = await countCatalogItems(prisma, businessId, {
    source: catalogReadSource(),
  });
  if (existing > 0) return { status: 'skipped', items: existing };
  const repo = new CatalogRepository(prisma as unknown as PrismaService);
  const { categories, items } = build();
  const written = await repo.write(businessId, (menu) => {
    // Re-checked under the head lock: a concurrent writer may have filled it.
    if (menu.items.length > 0) return NO_CATALOG_CHANGE;
    menu.categories = categories;
    menu.items = items;
    return undefined;
  });
  if (!written.written) {
    return { status: 'skipped', items: written.menu.items.length };
  }
  await prisma.$executeRaw`
    UPDATE menu_items SET menu_version = 1.0, last_published = now()
     WHERE id = (SELECT h.id FROM menu_items h WHERE h.business_id = ${businessId}
                  ORDER BY h.created_at ASC, h.id ASC LIMIT 1)`;
  return {
    status: 'seeded',
    categories: categories.length,
    items: items.length,
    revision: written.revision,
  };
}
