import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  compare,
  grownEntries,
  h1InScope,
  kpiOverflows,
  scan,
  shapeOf,
} from '../../scripts/check-ui-structure.mjs';

/** UI-3: the page-structure guard (archetypes.md §10). */

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function tree(files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), 'ui-structure-'));
  dirs.push(root);
  for (const [rel, body] of Object.entries(files)) {
    const file = join(root, rel);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, body);
  }
  return root;
}

const empty = () => ({ exempt: [], rawTables: {}, pageH1: {}, privateCopies: {} });
const kpis = (n: number) => `<KpiGrid label="x">${'<Kpi label="a" />'.repeat(n)}</KpiGrid>`;

describe('shapeOf', () => {
  it('flags private page parts by name', () => {
    expect(shapeOf('src/lib/x/OrdersPageHeader.svelte', '')).toBe('PageHeader');
    expect(shapeOf('src/lib/x/ListEmpty.svelte', '')).toBe('PageEmpty');
    expect(shapeOf('src/lib/x/HqPlanNotice.svelte', '')).toBe('PageEmpty');
    expect(shapeOf('src/lib/x/SalesKpiRow.svelte', '')).toBe('KpiGrid + Kpi');
    expect(shapeOf('src/lib/x/OutletsStrip.svelte', '')).toBe('KpiGrid + Kpi');
    expect(shapeOf('src/lib/x/ListToolbar.svelte', '')).toBe('FilterBar');
  });

  it('flags a *Header only when it is a page header', () => {
    expect(shapeOf('src/lib/x/BooksHeader.svelte', '<h1>Books</h1>')).toBe('PageHeader');
    expect(shapeOf('src/lib/x/BooksHeader.svelte', '<PageHeader title="Books" />')).toBe(
      'PageHeader',
    );
    expect(shapeOf('src/lib/x/DialogHeader.svelte', '<h2>Edit</h2>')).toBeNull();
  });

  it('lets a skeleton that only composes the shared skeletons through', () => {
    expect(shapeOf('src/lib/x/BooksSkeleton.svelte', '<Skeleton class="h-4" />')).not.toBeNull();
    expect(
      shapeOf('src/lib/x/BooksSkeleton.svelte', '<KpiGrid loading /><TableSkeleton rows={4} />'),
    ).toBeNull();
    expect(
      shapeOf('src/lib/x/BooksSkeleton.svelte', '<TableSkeleton /><Table.Root></Table.Root>'),
    ).not.toBeNull();
  });

  it('skips routes, guest and till folders and ordinary names', () => {
    expect(shapeOf('src/routes/x/ListEmpty.svelte', '')).toBeNull();
    expect(shapeOf('src/lib/store/StoreHeader.svelte', '<h1>Menu</h1>')).toBeNull();
    expect(shapeOf('src/lib/pos/CartEmpty.svelte', '')).toBeNull();
    expect(shapeOf('src/lib/x/OrderRow.svelte', '<h1>x</h1>')).toBeNull();
    expect(shapeOf('src/lib/billing/EMandateNotice.svelte', '')).toBeNull();
  });
});

describe('h1InScope', () => {
  it('covers staff pages, not guest, public, auth or till pages', () => {
    expect(h1InScope('src/routes/(protected)/[business]/[slug]/gst/+page.svelte')).toBe(true);
    expect(h1InScope('src/routes/(protected)/admin/users/[id]/+page.svelte')).toBe(true);
    expect(h1InScope('src/routes/(store)/account/+page.svelte')).toBe(false);
    expect(h1InScope('src/routes/(public)/credits/+page.svelte')).toBe(false);
    expect(h1InScope('src/routes/(protected)/[business]/[slug]/pos/+page.svelte')).toBe(false);
    expect(h1InScope('src/routes/(protected)/[business]/[slug]/gst/+layout.svelte')).toBe(false);
  });
});

describe('kpiOverflows', () => {
  it('fails a KpiGrid with more than six Kpis', () => {
    expect(kpiOverflows(kpis(6))).toEqual([]);
    expect(kpiOverflows(`\n${kpis(7)}`)).toEqual([{ line: 2, count: 7 }]);
  });
});

describe('scan + compare', () => {
  const page = 'src/routes/(protected)/[business]/[slug]/books/+page.svelte';
  const files = {
    [page]: `<script>import Head from '$lib/books/BooksHeader.svelte';</script>
<!-- <table> in a comment is ignored -->
<h1>Books</h1><table></table><Head />`,
    'src/lib/books/BooksHeader.svelte': '<h1>Books</h1>',
    'src/lib/books/Other.svelte': `<script>import Head from './BooksHeader.svelte';</script>`,
    'src/lib/section/SectionView.svelte': '<table></table>',
    'src/lib/books/Box.stories.svelte': '<table></table>',
  };

  it('counts tables, page h1s and importers; exempt files and stories are skipped', () => {
    const root = tree(files);
    const found = scan(
      {
        ...empty(),
        exempt: ['src/lib/section/SectionView.svelte'],
        privateCopies: { 'src/lib/books/BooksHeader.svelte': 2 },
      },
      root,
    );
    expect(found.rawTables).toEqual({ [page]: 1 });
    expect(found.pageH1).toEqual({ [page]: 1 });
    expect(found.privateCopies).toEqual({ 'src/lib/books/BooksHeader.svelte': 2 });
    expect(found.shapes).toEqual([]);
  });

  it('a file not in the baseline is a new private copy', () => {
    const found = scan(empty(), tree(files));
    expect(found.shapes).toEqual([
      { file: 'src/lib/books/BooksHeader.svelte', part: 'PageHeader' },
    ]);
  });

  it('fails above the baseline, notes what can shrink, links the doc', () => {
    const exempt = ['src/lib/section/SectionView.svelte'];
    const found = scan(
      { ...empty(), exempt, privateCopies: { 'src/lib/books/BooksHeader.svelte': 1 } },
      tree(files),
    );
    const { problems, shrinkable } = compare(found, {
      exempt,
      rawTables: { [page]: 2, 'src/lib/gone.svelte': 1 },
      pageH1: {},
      privateCopies: { 'src/lib/books/BooksHeader.svelte': 1 },
    });
    expect(problems).toHaveLength(2);
    expect(problems[0]).toContain('1 hand-rolled <h1>, 0 allowed');
    expect(problems[0]).toContain(
      'use PageHeader: docs/frontend/design/archetypes.md#page-headers',
    );
    expect(problems[1]).toContain('2 importer(s), 1 allowed');
    expect(shrinkable).toEqual([
      `rawTables: ${page} 2 → 1`,
      'rawTables: src/lib/gone.svelte 1 → gone',
    ]);
  });
});

describe('grownEntries', () => {
  it('lists entries the base copy lacks or has lower', () => {
    const base = { ...empty(), rawTables: { a: 2 }, privateCopies: { c: 3 } };
    expect(
      grownEntries({ ...empty(), rawTables: { a: 1 }, privateCopies: { c: 3 } }, base),
    ).toEqual([]);
    expect(
      grownEntries(
        { ...empty(), exempt: ['z'], rawTables: { a: 3, b: 1 }, privateCopies: {} },
        base,
      ),
    ).toEqual(['rawTables: a 2 → 3', 'rawTables: b new → 1', 'exempt: z (new exemption)']);
  });
});
