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
 * franchise it belongs to (LOC-1: membership is `businesses.franchise_id`;
 * leaving the franchise, or the franchise's deletion, which unlinks every
 * outlet, takes the brand catalog out of the scope at once, and the
 * membership change bumps the outlet's revision in the same transaction).
 * A brand catalog's prices are in its `currency`: an outlet in another
 * currency doesn't get it (a brand price is never charged in a currency it
 * wasn't set in). Brand-catalog *writes* are not authorised by this
 * scope: they go through franchise HQ routes (`validateFranchiseAccess`,
 * `hqScope`; CAT-8).
 *
 * Writes use the separate, local-only `catalog_write_scope` (CAT-3): the
 * business's own catalog and nothing else, so a member outlet's manager can
 * never write the brand catalog through an outlet route.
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
      JOIN businesses b ON b.franchise_id = c.franchise_id AND b.currency = c.currency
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

/** SQL text without comments and string literals (a tripwire, not a parser). */
function code(text: string): string {
  return text
    .replace(/--[^\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/'(?:[^']|'')*'/g, "''");
}

/**
 * The statement names the scope outside comments and literals. A tripwire
 * against forgetting the join, NOT a guarantee: the real control is that one
 * repository builds every catalog query from fixed fragments and its specs
 * assert the join shape (§3.4).
 */
function referencesScope(sql: Prisma.Sql): boolean {
  return new RegExp(`\\b${CATALOG_SCOPE}\\b`).test(code(sql.sql));
}

/**
 * True when `sql` is a scoped catalog statement: it opens with the
 * `catalog_scope` CTE and its body references it. Repository specs assert
 * this on every query they issue (§3.4). With `businessId`, the scope's two
 * bound values must also be that business, so a statement built for another
 * business fails.
 */
export function isCatalogScoped(sql: Prisma.Sql, businessId?: string): boolean {
  if (
    businessId !== undefined &&
    (sql.values[0] !== businessId || sql.values[1] !== businessId)
  ) {
    return false;
  }
  const text = code(sql.text).replace(/\s+/g, ' ').trim();
  const head =
    /^WITH catalog_scope AS \( SELECT c\.id FROM catalogs c WHERE c\.business_id = \$1 UNION ALL SELECT c\.id FROM catalogs c JOIN businesses b ON b\.franchise_id = c\.franchise_id AND b\.currency = c\.currency WHERE b\.id = \$2 \)/;
  if (!head.test(text)) return false;
  const body = text.replace(head, '');
  return new RegExp(`\\b${CATALOG_SCOPE}\\b`).test(body);
}

// ── Write scope (CAT-3) ─────────────────────────────────────────────────

/** The write CTE's name: the business's own (local) catalog only. */
export const CATALOG_WRITE_SCOPE = 'catalog_write_scope';

/**
 * Who a write scope is for: a business (string; its own local catalog) or,
 * CAT-8, a franchise (`{ franchiseId }`; its brand catalog). Only the
 * franchise HQ routes build a brand owner, after `validateFranchiseAccess`.
 */
export type CatalogWriteOwner = string | BrandWriteOwner;
export interface BrandWriteOwner {
  readonly franchiseId: string;
  readonly [BRAND_OWNER]: true;
}

/**
 * Module-private brand: only `brandOwner()` stamps it, so an object that
 * merely looks like `{ franchiseId }` (an untyped request value: `qs` turns
 * `?businessId[franchiseId]=X` into one) is never a brand owner; it fails the
 * business-id check instead.
 */
const BRAND_OWNER: unique symbol = Symbol('catalog.brandOwner');

/**
 * The brand write owner for `franchiseId`. Call it only after
 * `validateFranchiseAccess` on an HQ route (`BrandCatalogService`).
 */
export function brandOwner(franchiseId: string): BrandWriteOwner {
  if (typeof franchiseId !== 'string' || franchiseId.trim() === '') {
    throw new Error('CatalogScope: a franchiseId is required');
  }
  return Object.freeze({ franchiseId, [BRAND_OWNER]: true as const });
}

export function isBrandOwner(
  owner: CatalogWriteOwner,
): owner is BrandWriteOwner {
  return (
    typeof owner === 'object' &&
    owner !== null &&
    (owner as Partial<BrandWriteOwner>)[BRAND_OWNER] === true
  );
}

/** The owner's `catalog_codes.scope_key` (`b:<businessId>` / `f:<franchiseId>`). */
export function ownerScopeKey(owner: CatalogWriteOwner): string {
  return isBrandOwner(owner) ? `f:${owner.franchiseId}` : `b:${owner}`;
}

/**
 * `catalog_write_scope AS (…)`: the one catalog the owner may write. For a
 * business, its own: a brand (franchise) catalog has `business_id` NULL, so
 * it is never in it (brand writes go only through franchise HQ routes,
 * CAT-8). For a franchise (CAT-8, HQ routes only), its brand catalog; a
 * business catalog has `franchise_id` NULL, so it is never in that one.
 */
export function catalogWriteScopeCte(owner: CatalogWriteOwner): Prisma.Sql {
  if (isBrandOwner(owner)) {
    const f = owner.franchiseId;
    if (typeof f !== 'string' || f.trim() === '') {
      throw new Error('CatalogScope: a franchiseId is required');
    }
    return Prisma.sql`catalog_write_scope AS (
    SELECT c.id FROM catalogs c WHERE c.franchise_id = ${f}
  )`;
  }
  requireBusinessId(owner);
  return Prisma.sql`catalog_write_scope AS (
    SELECT c.id FROM catalogs c WHERE c.business_id = ${owner}
  )`;
}

function referencesWriteScope(sql: Prisma.Sql): boolean {
  return new RegExp(`\\b${CATALOG_WRITE_SCOPE}\\b`).test(code(sql.sql));
}

/**
 * `WITH catalog_write_scope AS (…) <statement>`. The statement must join or
 * filter on `catalog_write_scope`, or it throws.
 */
export function withCatalogWriteScope(
  owner: CatalogWriteOwner,
  statement: Prisma.Sql,
  moreCtes: readonly Prisma.Sql[] = [],
): Prisma.Sql {
  if (!referencesWriteScope(statement)) {
    throw new Error(
      `CatalogScope: the statement must join or filter on ${CATALOG_WRITE_SCOPE}`,
    );
  }
  const ctes = [catalogWriteScopeCte(owner), ...moreCtes];
  return Prisma.sql`WITH ${Prisma.join(ctes, ', ')} ${statement}`;
}

/**
 * True when `sql` opens with the local-only write CTE and its body
 * references it (with `businessId`: bound to that business).
 */
export function isCatalogWriteScoped(
  sql: Prisma.Sql,
  businessId?: string,
): boolean {
  if (businessId !== undefined && sql.values[0] !== businessId) return false;
  const text = code(sql.text).replace(/\s+/g, ' ').trim();
  const head =
    /^WITH catalog_write_scope AS \( SELECT c\.id FROM catalogs c WHERE c\.business_id = \$1 \)/;
  if (!head.test(text)) return false;
  return new RegExp(`\\b${CATALOG_WRITE_SCOPE}\\b`).test(
    text.replace(head, ''),
  );
}

/**
 * CAT-8: true when `sql` opens with the brand write CTE (a franchise's brand
 * catalog) and its body references it (with `franchiseId`: bound to it).
 */
export function isBrandWriteScoped(
  sql: Prisma.Sql,
  franchiseId?: string,
): boolean {
  if (franchiseId !== undefined && sql.values[0] !== franchiseId) return false;
  const text = code(sql.text).replace(/\s+/g, ' ').trim();
  const head =
    /^WITH catalog_write_scope AS \( SELECT c\.id FROM catalogs c WHERE c\.franchise_id = \$1 \)/;
  if (!head.test(text)) return false;
  return new RegExp(`\\b${CATALOG_WRITE_SCOPE}\\b`).test(
    text.replace(head, ''),
  );
}

/** The scope helpers as one import (`CatalogScope.wrap(businessId, sql)`). */
export const CatalogScope = {
  name: CATALOG_SCOPE,
  cte: catalogScopeCte,
  wrap: withCatalogScope,
  isScoped: isCatalogScoped,
  writeName: CATALOG_WRITE_SCOPE,
  writeCte: catalogWriteScopeCte,
  wrapWrite: withCatalogWriteScope,
  isWriteScoped: isCatalogWriteScoped,
  isBrandWriteScoped,
} as const;
