import type { Prisma } from '@prisma/client';
import { explodeMenu } from 'src/modules/catalog/catalog-shape';

/** The stored blob a unit spec keeps (what its `catalogHead.findFirst` mock returns). */
interface StoredHead {
  categories?: unknown;
  revision?: number | null;
  menuVersion?: unknown;
}

type Load = (businessId: string) => unknown;

/**
 * The business a catalog read statement is scoped to: the first bound
 * value, which `withCatalogScope` puts in the `catalog_scope` CTE.
 */
export function scopedBusinessId(q: unknown): string {
  const values = (q as Prisma.Sql | undefined)?.values;
  const first: unknown = Array.isArray(values) ? values[0] : undefined;
  return typeof first === 'string' ? first : '';
}

/** The SQL text of a `$queryRaw` call (Prisma.Sql or a tagged template). */
export function sqlText(q: unknown): string {
  if (Array.isArray(q)) return q.join('?');
  const sql = (q as Prisma.Sql | undefined)?.sql;
  return typeof sql === 'string' ? sql : '';
}

/** A CAT-4/5 catalog read statement (it opens with the head CTE). */
export const isCatalogRead = (q: unknown): boolean =>
  /catalog_head AS \(/.test(sqlText(q));

/** The fake catalog id the blob's rows are exploded into. */
export const FAKE_CATALOG_ID = 'fake-catalog';

/**
 * What a catalog read statement returns for a spec's stored blob (CAT-7a:
 * the rows are the only source, so the blob is exploded into rows, as a
 * catalog write would store it): the head and every row of the blob, which
 * `readGuestMenu`, `readPricingMenu`, `readCatalogItems` assemble and narrow
 * themselves. No head → no row. (Kept under its pre-CAT-7a name.)
 */
export function staleCatalogRow(head: StoredHead | null | undefined) {
  if (!head) return [];
  const info = {
    revision: Number(head.revision ?? 0),
    menuVersion:
      typeof head.menuVersion === 'number' ||
      typeof head.menuVersion === 'string'
        ? Number(head.menuVersion)
        : 1,
  };
  const ex = explodeMenu(head.categories ?? {}, {
    businessId: 'fake',
    catalogId: FAKE_CATALOG_ID,
    head: info,
    now: '2026-01-01T00:00:00.000Z',
  });
  const rows: Partial<typeof ex.rows> = { ...ex.rows };
  delete rows.head;
  return [
    {
      head: {
        revision: info.revision,
        menuVersion: String(info.menuVersion),
        lastPublished: null,
        stamp: null,
        catalogId: FAKE_CATALOG_ID,
      },
      rows,
      overrides: [],
    },
  ];
}

/**
 * For guest/customer unit specs (CAT-5) that keep the stored menu as a
 * `catalogHead.findFirst` mock: wraps (or adds) the fake client's
 * `$queryRaw` so every catalog read statement answers with that blob's
 * rows (`staleCatalogRow`). Other raw statements go
 * to the spec's own `$queryRaw` (or resolve `[]`). The rows path itself is
 * covered by `catalog-reader.spec.ts` and the `catalog-reads` /
 * `catalog-guest-reads` e2e on pos_test. Returns the client.
 */
export function withStaleCatalogReads<T extends object>(
  client: T,
  load?: Load,
): T {
  const c = client as Record<string, unknown> & {
    catalogHead?: { findFirst?: (...a: unknown[]) => unknown };
    $queryRaw?: (...a: unknown[]) => unknown;
  };
  const original = c.$queryRaw;
  // The pre-CAT-5 call, keyed on the business the statement is scoped to,
  // so a spec's tenant assertions on `findFirst` still hold.
  const read: Load =
    load ??
    ((businessId) =>
      c.catalogHead?.findFirst
        ? c.catalogHead.findFirst({
            where: { businessId },
            orderBy: { createdAt: 'asc' },
            select: { categories: true },
          })
        : Promise.resolve(null));
  const fn = jest.fn(
    async (q: unknown, ...rest: unknown[]): Promise<unknown> => {
      if (isCatalogRead(q)) {
        const head: unknown = await read(scopedBusinessId(q));
        return staleCatalogRow(head);
      }
      return original ? (original.call(client, q, ...rest) as unknown) : [];
    },
  );
  c.$queryRaw = fn;
  return client;
}
