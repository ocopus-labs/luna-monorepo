import { Prisma } from '@prisma/client';
import { catalogReadSource, readCatalogItems } from 'src/modules/catalog';
import {
  menuNameTranslations,
  normaliseMenuTranslations,
  type MenuNameTranslations,
  type MenuTextTranslations,
} from '@ocopus/domain';

/**
 * The multilingual menu on printed tickets (i18n PR 4, plan §4/§5): a KOT or
 * bill line carries the item's Hindi / Marathi name so a kitchen printer set
 * to Marathi prints it (client-core `kotPrintedName`). Guest orders already
 * keep the names on their lines; staff orders get them here, from the
 * current menu, at print time. Display only: amounts never change.
 */

interface RawRunner {
  $queryRaw<T = unknown>(
    query: Prisma.Sql | TemplateStringsArray,
    ...values: unknown[]
  ): Prisma.PrismaPromise<T>;
}

/**
 * The names of the given menu items that have any translation, read from
 * this business's catalog only (CAT-5: the live `catalog_items` rows with
 * those ids, one statement through the catalog scope; the compat copy with
 * `CATALOG_READS=json` or stale rows). Never throws: on any error the map
 * is empty.
 */
export async function loadMenuNameTranslations(
  prisma: RawRunner,
  businessId: string,
  menuItemIds: readonly string[],
): Promise<Map<string, MenuNameTranslations>> {
  const ids = [
    ...new Set(menuItemIds.filter((id) => typeof id === 'string' && id)),
  ];
  const out = new Map<string, MenuNameTranslations>();
  if (!ids.length || typeof prisma.$queryRaw !== 'function') return out;
  // Names are cosmetic: a failed lookup prints the stored names, never
  // fails the KOT or the bill.
  const items: ReadonlyArray<{ id?: unknown; translations?: unknown }> =
    await readCatalogItems(
      prisma as Parameters<typeof readCatalogItems>[0],
      businessId,
      { ids, source: catalogReadSource() },
    ).then(
      (menu) => menu.items ?? [],
      () => [],
    );
  const wanted = new Set(ids);
  for (const item of items) {
    const id = item?.id;
    if (typeof id !== 'string' || !wanted.has(id)) continue;
    const t = menuNameTranslations(item.translations);
    if (t && !out.has(id)) out.set(id, t);
  }
  return out;
}

/**
 * Lines with `translations` filled from the menu where they have none (a
 * line placed with names keeps its own). Returns new objects; never touches
 * prices or quantities.
 */
export function withLineTranslations<
  T extends { menuItemId?: string | null; translations?: unknown },
>(lines: readonly T[], names: ReadonlyMap<string, MenuNameTranslations>): T[] {
  return lines.map((line) => {
    if (line.translations || !line.menuItemId) return line;
    const t = names.get(line.menuItemId);
    return t ? { ...line, translations: t } : line;
  });
}

/**
 * A new order line's names in Hindi / Marathi, from its menu item (names
 * only, never the description): `{}` when the item has none, so the line is
 * exactly as before.
 */
export function lineTranslations(menuItem: object): {
  translations?: MenuNameTranslations;
} {
  const translations = menuNameTranslations(
    (menuItem as { translations?: unknown }).translations,
  );
  return translations ? { translations } : {};
}

/**
 * A menu entity's `translations` for a public (guest) menu payload: names and
 * descriptions, re-normalised (the stored JSON is tenant data), or nothing.
 */
export function publicTranslations(raw: unknown): {
  translations?: MenuTextTranslations;
} {
  const translations = normaliseMenuTranslations(raw, { description: true });
  return translations ? { translations } : {};
}
