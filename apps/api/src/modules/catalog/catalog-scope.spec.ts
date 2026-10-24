import { Prisma } from '@prisma/client';
import {
  CATALOG_SCOPE,
  CatalogScope,
  catalogScopeCte,
  catalogWriteScopeCte,
  brandOwner,
  isBrandWriteScoped,
  isCatalogScoped,
  isCatalogWriteScoped,
  ownerScopeKey,
  withCatalogScope,
  withCatalogWriteScope,
} from './catalog-scope';

const norm = (s: string) => s.replace(/\s+/g, ' ').trim();

describe('CatalogScope (CAT-1, foundations plan §3.4)', () => {
  it('the CTE unions the local catalog and the franchise brand catalog (same currency only, LOC-1)', () => {
    const cte = catalogScopeCte('biz-1');
    expect(norm(cte.sql)).toBe(
      'catalog_scope AS ( SELECT c.id FROM catalogs c WHERE c.business_id = ? ' +
        'UNION ALL SELECT c.id FROM catalogs c ' +
        'JOIN businesses b ON b.franchise_id = c.franchise_id AND b.currency = c.currency WHERE b.id = ? )',
    );
    // The business id is bound twice, never interpolated.
    expect(cte.values).toEqual(['biz-1', 'biz-1']);
    expect(cte.sql).not.toContain('biz-1');
  });

  it('wraps a statement in one round trip with $1/$2 for the scope', () => {
    const q = withCatalogScope(
      'biz-1',
      Prisma.sql`SELECT i.id FROM catalog_items i
        JOIN catalog_scope s ON s.id = i.catalog_id
        WHERE i.id = ${'item-9'} AND i.archived_at IS NULL`,
    );
    expect(norm(q.text)).toMatch(
      /^WITH catalog_scope AS \( SELECT c\.id FROM catalogs c WHERE c\.business_id = \$1 .* WHERE b\.id = \$2 \) SELECT i\.id FROM catalog_items i JOIN catalog_scope s ON s\.id = i\.catalog_id WHERE i\.id = \$3 AND i\.archived_at IS NULL$/,
    );
    expect(q.values).toEqual(['biz-1', 'biz-1', 'item-9']);
    expect(isCatalogScoped(q)).toBe(true);
  });

  it('appends further CTEs after the scope', () => {
    const q = withCatalogScope(
      'biz-1',
      Prisma.sql`SELECT * FROM wanted w JOIN catalog_items i ON i.id = w.id
        JOIN catalog_scope s ON s.id = i.catalog_id`,
      [Prisma.sql`wanted AS (SELECT unnest(${['a', 'b']}::text[]) AS id)`],
    );
    expect(norm(q.sql)).toContain('), wanted AS (');
    expect(q.values).toEqual(['biz-1', 'biz-1', ['a', 'b']]);
    expect(isCatalogScoped(q)).toBe(true);
  });

  it('refuses a statement that never touches the scope', () => {
    expect(() =>
      withCatalogScope('biz-1', Prisma.sql`SELECT * FROM catalog_items`),
    ).toThrow(/must join or filter on catalog_scope/);
  });

  it('refuses an empty business id', () => {
    expect(() => catalogScopeCte('')).toThrow(/businessId is required/);
    expect(() => catalogScopeCte('  ')).toThrow(/businessId is required/);
  });

  it('isCatalogScoped rejects unscoped or hand-rolled statements', () => {
    expect(isCatalogScoped(Prisma.sql`SELECT * FROM catalog_items`)).toBe(
      false,
    );
    // A CTE named catalog_scope that isn't ours (e.g. no franchise branch).
    expect(
      isCatalogScoped(
        Prisma.sql`WITH catalog_scope AS (SELECT id FROM catalogs) SELECT * FROM catalog_scope`,
      ),
    ).toBe(false);
    // The scope CTE with a body that ignores it.
    const cte = catalogScopeCte('biz-1');
    expect(
      isCatalogScoped(Prisma.sql`WITH ${cte} SELECT * FROM catalog_items`),
    ).toBe(false);
  });

  it('does not count the scope named only in a comment or a literal', () => {
    expect(() =>
      withCatalogScope(
        'biz-1',
        Prisma.sql`SELECT * FROM catalog_items WHERE true -- catalog_scope`,
      ),
    ).toThrow(/must join or filter on catalog_scope/);
    expect(() =>
      withCatalogScope(
        'biz-1',
        Prisma.sql`SELECT * FROM catalog_items /* catalog_scope */`,
      ),
    ).toThrow(/must join or filter on catalog_scope/);
    expect(() =>
      withCatalogScope(
        'biz-1',
        Prisma.sql`SELECT 'catalog_scope' AS x FROM catalog_items`,
      ),
    ).toThrow(/must join or filter on catalog_scope/);
  });

  it('with a businessId, isCatalogScoped checks the bound values too', () => {
    const q = withCatalogScope(
      'biz-1',
      Prisma.sql`SELECT s.id FROM catalog_scope s`,
    );
    expect(isCatalogScoped(q, 'biz-1')).toBe(true);
    expect(isCatalogScoped(q, 'biz-2')).toBe(false);
  });

  it('exposes the helpers as one object', () => {
    expect(CatalogScope.name).toBe(CATALOG_SCOPE);
    expect(CatalogScope.cte).toBe(catalogScopeCte);
    expect(CatalogScope.wrap).toBe(withCatalogScope);
    expect(CatalogScope.isScoped).toBe(isCatalogScoped);
  });
});

describe('CatalogScope write scope (CAT-3)', () => {
  it('is the business own catalog only (never a brand catalog)', () => {
    const cte = catalogWriteScopeCte('biz-1');
    expect(norm(cte.sql)).toBe(
      'catalog_write_scope AS ( SELECT c.id FROM catalogs c WHERE c.business_id = ? )',
    );
    expect(cte.sql).not.toContain('franchise');
    expect(cte.values).toEqual(['biz-1']);
  });

  it('wraps a statement that names it, and refuses one that does not', () => {
    const q = withCatalogWriteScope(
      'biz-1',
      Prisma.sql`UPDATE catalog_items t SET name = ${'x'}
        FROM catalog_write_scope s WHERE s.id = t.catalog_id`,
    );
    expect(isCatalogWriteScoped(q, 'biz-1')).toBe(true);
    expect(isCatalogWriteScoped(q, 'biz-2')).toBe(false);
    expect(isCatalogScoped(q)).toBe(false);
    expect(() =>
      withCatalogWriteScope(
        'biz-1',
        Prisma.sql`UPDATE catalog_items SET name = 'x'`,
      ),
    ).toThrow(/catalog_write_scope/);
    // A read-scoped statement is not a write-scoped one.
    const read = withCatalogScope(
      'biz-1',
      Prisma.sql`SELECT 1 FROM catalog_items i JOIN catalog_scope s ON s.id = i.catalog_id`,
    );
    expect(isCatalogWriteScoped(read)).toBe(false);
  });
});

describe('CatalogScope: brand write scope (CAT-8a)', () => {
  it('a franchise owner writes only its brand catalog (franchise_id, never business_id)', () => {
    const cte = catalogWriteScopeCte(brandOwner('fr-1'));
    expect(norm(cte.sql)).toBe(
      'catalog_write_scope AS ( SELECT c.id FROM catalogs c WHERE c.franchise_id = ? )',
    );
    expect(cte.values).toEqual(['fr-1']);
    expect(() => brandOwner(' ')).toThrow(/franchiseId is required/);
    // A look-alike object (an untyped request value) is never a brand owner:
    // it fails the business-id check.
    expect(() =>
      catalogWriteScopeCte({ franchiseId: 'fr-1' } as never),
    ).toThrow(/businessId is required/);
    expect(ownerScopeKey(brandOwner('fr-1'))).toBe('f:fr-1');
    expect(ownerScopeKey('biz-1')).toBe('b:biz-1');
  });

  it('brand-scoped and business-scoped statements never pass for each other', () => {
    const body = Prisma.sql`DELETE FROM catalog_items t USING catalog_write_scope s WHERE s.id = t.catalog_id`;
    const brand = withCatalogWriteScope(brandOwner('fr-1'), body);
    const local = withCatalogWriteScope('biz-1', body);
    expect(isBrandWriteScoped(brand, 'fr-1')).toBe(true);
    expect(isBrandWriteScoped(brand, 'fr-2')).toBe(false);
    expect(isCatalogWriteScoped(brand)).toBe(false);
    expect(isBrandWriteScoped(local)).toBe(false);
    expect(isCatalogWriteScoped(local, 'biz-1')).toBe(true);
  });
});
