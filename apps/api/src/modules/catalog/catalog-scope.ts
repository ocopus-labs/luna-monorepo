import { Prisma } from '@prisma/client';

/**
 * Tenant isolation for the relational catalog (CAT-1, foundations plan §3.4).
 *
 * Rows keyed only by `catalog_id` (catalog_items, catalog_options, …) are not
 * tenant models: a brand catalog (owned by a franchise) is shared by every
 * member business, so the tenant extension cannot inject `business_id`
 * without hiding it. Instead every statement over those tables starts with
 * the `catalog_scope` CTE below and joins or filters on it, so scoping costs
 * no extra round trip:
 *
 *   WITH catalog_scope AS (…)
 *   SELECT … FROM catalog_items i
 *   JOIN catalog_scope s ON s.id = i.catalog_id
 *   WHERE …
 *
 * A business's catalogs = its own (local) catalog ∪ the brand catalog of the
 * franchise it belongs to. Brand-catalog *writes* are not authorised by this
 * scope: they go through franchise HQ routes (`validateFranchiseAccess`,
 * `hqScope`; CAT-8). Nothing uses this until CAT-3/CAT-4.
 */

/** The CTE's name, which every scoped statement must reference. */
export const CATALOG_SCOPE = 'catalog_scope';

function requireBusinessId(businessId: string): void {
  if (typeof businessId !== 'string' || businessId.trim() === '') {
    throw new Error('CatalogScope: a businessId is required');
  }
}

/**
 * `catalog_scope AS (…)`: the ids of the catalogs `businessId` may read.
 * Parameterised (never interpolated).
 */
export function catalogScopeCte(businessId: string): Prisma.Sql {
  requireBusinessId(businessId);
  return Prisma.sql`catalog_scope AS (
    SELECT c.id FROM catalogs c WHERE c.business_id = ${businessId}
    UNION ALL
    SELECT c.id FROM catalogs c
      JOIN businesses b ON b.franchise_id = c.franchise_id
     WHERE b.id = ${businessId}
  )`;
}

/**
 * `WITH catalog_scope AS (…)[, <more CTEs>] <statement>`. The statement must
 * reference `catalog_scope`; a statement that doesn't would read unscoped
 * rows, so it throws instead.
 */
export function withCatalogScope(
  businessId: string,
  statement: Prisma.Sql,
  moreCtes: readonly Prisma.Sql[] = [],
): Prisma.Sql {
  if (!referencesScope(statement)) {
    throw new Error(
      `CatalogScope: the statement must join or filter on ${CATALOG_SCOPE}`,
    );
  }
  const ctes = [catalogScopeCte(businessId), ...moreCtes];
  return Prisma.sql`WITH ${Prisma.join(ctes, ', ')} ${statement}`;
}

function referencesScope(sql: Prisma.Sql): boolean {
  return new RegExp(`\\b${CATALOG_SCOPE}\\b`).test(sql.sql);
}

/**
 * True when `sql` is a scoped catalog statement: it opens with the
 * `catalog_scope` CTE and its body references it. Repository specs assert
 * this on every query they issue (§3.4).
 */
export function isCatalogScoped(sql: Prisma.Sql): boolean {
  const text = sql.text.replace(/\s+/g, ' ').trim();
  const head =
    /^WITH catalog_scope AS \( SELECT c\.id FROM catalogs c WHERE c\.business_id = \$1 UNION ALL SELECT c\.id FROM catalogs c JOIN businesses b ON b\.franchise_id = c\.franchise_id WHERE b\.id = \$2 \)/;
  if (!head.test(text)) return false;
  const body = text.replace(head, '');
  return new RegExp(`\\b${CATALOG_SCOPE}\\b`).test(body);
}

/** The scope helpers as one import (`CatalogScope.wrap(businessId, sql)`). */
export const CatalogScope = {
  name: CATALOG_SCOPE,
  cte: catalogScopeCte,
  wrap: withCatalogScope,
  isScoped: isCatalogScoped,
} as const;
