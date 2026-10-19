import { Prisma } from '@prisma/client';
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
 * this business's menu only (`restaurant_id`). One small query: Postgres
 * picks the few item objects out of the menu JSON, so the whole menu is
 * never sent. Never throws: on any error the map is empty.
 */
export async function loadMenuNameTranslations(
  prisma: RawRunner,
  restaurantId: string,
  menuItemIds: readonly string[],
): Promise<Map<string, MenuNameTranslations>> {
  const ids = [
    ...new Set(menuItemIds.filter((id) => typeof id === 'string' && id)),
  ];
  const out = new Map<string, MenuNameTranslations>();
  if (!ids.length || typeof prisma.$queryRaw !== 'function') return out;
  // Names are cosmetic: a failed lookup prints the stored names, never
  // fails the KOT or the bill.
  const rows = await prisma
    .$queryRaw<{ id: string; translations: unknown }[]>(
      Prisma.sql`
    SELECT elem->>'id' AS id, elem->'translations' AS translations
    FROM menu_items m
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(m.categories->'items') = 'array'
           THEN m.categories->'items' ELSE '[]'::jsonb END
    ) elem
    WHERE m.restaurant_id = ${restaurantId}
      AND elem->'translations' IS NOT NULL
      AND elem->>'id' IN (${Prisma.join(ids)})`,
    )
    .catch(() => [] as { id: string; translations: unknown }[]);
  for (const row of rows ?? []) {
    const t = menuNameTranslations(row.translations);
    if (t && !out.has(row.id)) out.set(row.id, t);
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
