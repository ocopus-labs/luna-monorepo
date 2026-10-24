import type { Prisma } from '@prisma/client';

/** The stored head row a unit spec keeps (what `menuItem.findFirst` returns). */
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

/**
 * What the catalog read statement returns for a business whose rows are
 * stale: the head and the compat copy (so `readGuestMenu`,
 * `readPricingMenu`, `readCatalogItems` serve `menuResponseOf(copy)`,
 * exactly the pre-CAT-5 JSON read). No head → no row.
 */
export function staleCatalogRow(head: StoredHead | null | undefined) {
  if (!head) return [];
  return [
    {
      head: {
        revision: Number(head.revision ?? 0),
        menuVersion:
          typeof head.menuVersion === 'number' ||
          typeof head.menuVersion === 'string'
            ? String(head.menuVersion)
            : '1',
        lastPublished: null,
        stale: true,
        stamp: null,
      },
      json: head.categories ?? null,
      rows: null,
      overrides: null,
    },
  ];
}

/**
 * For guest/customer unit specs (CAT-5) that keep the stored menu as a
 * `menuItem.findFirst` mock: wraps (or adds) the fake client's `$queryRaw`
 * so every catalog read statement answers from that mock as the real
 * reader answers for stale rows (the compat copy). Other raw statements go
 * to the spec's own `$queryRaw` (or resolve `[]`). The rows path itself is
 * covered by `catalog-reader.spec.ts` and the `catalog-reads` /
 * `catalog-guest-reads` e2e on pos_test. Returns the client.
 */
export function withStaleCatalogReads<T extends object>(
  client: T,
  load?: Load,
): T {
  const c = client as Record<string, unknown> & {
    menuItem?: { findFirst?: (...a: unknown[]) => unknown };
    $queryRaw?: (...a: unknown[]) => unknown;
  };
  const original = c.$queryRaw;
  // The pre-CAT-5 call, keyed on the business the statement is scoped to,
  // so a spec's tenant assertions on `findFirst` still hold.
  const read: Load =
    load ??
    ((businessId) =>
      c.menuItem?.findFirst
        ? c.menuItem.findFirst({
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
