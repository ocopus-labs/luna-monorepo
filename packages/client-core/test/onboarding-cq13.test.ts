import { describe, expect, it } from 'vitest';
import {
  deriveSteps,
  parseCsv,
  parseMenuCsv,
  previewSteps,
  resumeSummary,
  visibleSteps,
} from '../src';

/**
 * CQ-13 (QA A-11, A-22, V-7, V-19, V-28): the setup wizard counts the
 * catalog from the server, previews the right steps per type, and says which
 * spreadsheet columns its simple import doesn't read.
 */

describe('catalog step from the server count (A-11, V-19)', () => {
  const visible = visibleSteps(['pos', 'menu']);
  // A resumed wizard: an earlier visit added 12 items, then the owner hit Skip
  // because the step had forgotten them.
  const resumed = {
    currentStepId: 'payment',
    furthestStepId: 'payment',
    skippedStepIds: ['catalog'],
    completed: { essentials: true },
    summaries: { catalog: '3 items in 0 categories' },
  };

  it('is done with the server summary when the business has items, whatever the state says', () => {
    const step = deriveSteps(resumed, visible, { items: 12, categories: 3 }).find(
      (s) => s.id === 'catalog',
    )!;
    expect(step.state).toBe('done');
    expect(step.summary).toBe('12 items in 3 categories');
  });

  it('is not done with no items, even if an older visit flagged it complete', () => {
    const steps = deriveSteps(
      { ...resumed, skippedStepIds: [], completed: { catalog: true } },
      visible,
      { items: 0, categories: 0 },
    );
    expect(steps.find((s) => s.id === 'catalog')).toMatchObject({
      state: 'upcoming',
      summary: null,
    });
    expect(
      deriveSteps(resumed, visible, { items: 0, categories: 0 }).find((s) => s.id === 'catalog')
        ?.state,
    ).toBe('skipped');
  });

  it('keeps the stored flags when no count is known (older callers)', () => {
    expect(deriveSteps(resumed, visible).find((s) => s.id === 'catalog')).toMatchObject({
      state: 'skipped',
      summary: '3 items in 0 categories',
    });
  });

  it('the resume card does not list the catalog as skipped once it has items', () => {
    const state = { ...resumed, selectedFeatures: ['pos', 'menu'] };
    expect(resumeSummary(state, { items: 12, categories: 3 }).skippedLabels).toEqual([]);
    expect(resumeSummary(state, { items: 0, categories: 0 }).skippedLabels).toHaveLength(1);
  });
});

describe('step preview before the business exists (A-22, V-28)', () => {
  it('shows only the steps every type has until a type is chosen', () => {
    expect(previewSteps('')).toEqual(['essentials', 'features', 'payment', 'launch']);
  });

  it('per type: a restaurant gets catalog and tables, a shop no tables, a salon neither', () => {
    expect(previewSteps('restaurant')).toEqual([
      'essentials',
      'features',
      'catalog',
      'tables',
      'payment',
      'launch',
    ]);
    expect(previewSteps('retail')).toEqual([
      'essentials',
      'features',
      'catalog',
      'payment',
      'launch',
    ]);
    expect(previewSteps('salon')).toEqual(['essentials', 'features', 'payment', 'launch']);
  });
});

describe('setup CSV columns (V-7, R-11)', () => {
  it('reports the columns it does not read, as typed', () => {
    const parsed = parseMenuCsv(
      'name,price,category,HSN,GST,MRP,barcode,size,colour,sku,veg\nKurta,999,Men,6109,5,1299,8901234567890,M,Blue,KU-M-BL,',
    );
    expect(parsed.hasHeader).toBe(true);
    expect(parsed.ignoredColumns).toEqual([
      'HSN',
      'GST',
      'MRP',
      'barcode',
      'size',
      'colour',
      'sku',
      'veg',
    ]);
    expect(parsed.unreadColumns).toBe(8);
    expect(parsed.rows[0]).toMatchObject({
      name: 'Kurta',
      price: 999,
      category: 'Men',
      errors: [],
    });
  });

  it('reads named columns in any order, so a shop sheet is not misread by position', () => {
    const parsed = parseMenuCsv('size,name,colour,price\nM,Kurta,Blue,999');
    expect(parsed.rows[0]).toMatchObject({
      name: 'Kurta',
      price: 999,
      category: 'General',
      errors: [],
    });
    expect(parsed.ignoredColumns).toEqual(['size', 'colour']);
  });

  it('a known shop header marks the header row even without a price column', () => {
    const parsed = parseMenuCsv('product,mrp,hsn\nKurta,1299,6109');
    expect(parsed.hasHeader).toBe(true);
    expect(parsed.ignoredColumns).toEqual(['mrp', 'hsn']);
    expect(parsed.rows[0]?.errors).toEqual(['Price is missing']);
  });

  it('reads the four classic columns and translations with nothing to report', () => {
    const parsed = parseMenuCsv('name,price,category,description,name_hi\nTea,20,Drinks,Hot,चाय');
    expect(parsed.ignoredColumns).toEqual([]);
    expect(parsed.unreadColumns).toBe(0);
    expect(parsed.rows[0]?.translations).toEqual({ hi: { name: 'चाय' } });
  });

  it('without a header, counts filled columns past the fourth', () => {
    expect(parseMenuCsv('Tea,20,Drinks,Hot,6109,5').unreadColumns).toBe(2);
    expect(parseMenuCsv('Tea,20,Drinks,Hot,,').unreadColumns).toBe(0);
  });
});

describe('parseCsv after the CQ-13 split', () => {
  it('keeps line breaks inside quotes, drops blank lines, treats CRLF as one break', () => {
    const CRLF = String.fromCharCode(13, 10);
    const text = ['a,"multi', 'line"', '', 'b,c', ''].join(CRLF) + 'x,"q ""z"""y,';
    expect(parseCsv(text)).toEqual([
      ['a', 'multi' + CRLF + 'line'],
      ['b', 'c'],
      ['x', 'q "z"y', ''],
    ]);
    expect(parseCsv('a"b,c')).toEqual([['a"b', 'c']]);
    expect(parseCsv('')).toEqual([]);
  });
});
