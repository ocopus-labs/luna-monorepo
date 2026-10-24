import { Prisma } from '@prisma/client';
import {
  CATALOG_SCOPE,
  CatalogScope,
  catalogScopeCte,
  isCatalogScoped,
  withCatalogScope,
} from './catalog-scope';

const norm = (s: string) => s.replace(/\s+/g, ' ').trim();

describe('CatalogScope (CAT-1, foundations plan §3.4)', () => {
  it('the CTE unions the local catalog and the franchise brand catalog', () => {
    const cte = catalogScopeCte('biz-1');
    expect(norm(cte.sql)).toBe(
      'catalog_scope AS ( SELECT c.id FROM catalogs c WHERE c.business_id = ? ' +
        'UNION ALL SELECT c.id FROM catalogs c ' +
        'JOIN businesses b ON b.franchise_id = c.franchise_id WHERE b.id = ? )',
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
