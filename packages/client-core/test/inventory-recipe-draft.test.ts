import { describe, expect, it } from 'vitest';
import { lineProblem, recipeDraftFrom, recipeSaveBody, type ItemRecipe } from '../src/index';

const line = (over: Record<string, unknown> = {}) => ({
  id: 'l1',
  inventoryItemId: 'paneer',
  name: 'Paneer',
  kind: 'raw',
  baseUnit: 'g',
  displayUnit: 'kg',
  archived: false,
  trackStock: true,
  qty: '120.000',
  unit: 'g',
  qtyBase: '120.000',
  grossBase: '120.000',
  yieldPct: '100.00',
  yieldPctOverride: null,
  lineCost: '45.60',
  ...over,
});

const recipe = {
  menuItemId: 'm1',
  stopWhenOut: false,
  needsReview: false,
  base: {
    id: 'r1',
    optionId: null,
    mode: 'base',
    scaleFactor: null,
    version: 1,
    needsReview: false,
    updatedAt: '',
    lines: [line()],
  },
  options: [
    {
      id: 'r2',
      optionId: 'large',
      mode: 'scale',
      scaleFactor: '1.500',
      version: 1,
      needsReview: false,
      updatedAt: '',
      lines: [],
      optionName: 'Large',
    },
    {
      id: 'r3',
      optionId: 'cheese',
      mode: 'add',
      scaleFactor: null,
      version: 1,
      needsReview: false,
      updatedAt: '',
      lines: [line({ inventoryItemId: 'mozz', qty: '20.000' })],
      optionName: 'Extra cheese',
    },
  ],
} as unknown as ItemRecipe;

describe('recipe draft', () => {
  it('round-trips the server recipe into a save body', () => {
    const d = recipeDraftFrom(recipe, {
      sizeIds: ['regular', 'large'],
      addOnIds: ['cheese', 'olives'],
    });
    expect(d.lines[0]!.qty).toBe('120');
    expect(d.sizes.regular!.mode).toBe('base');
    expect(d.sizes.large).toMatchObject({ mode: 'scale', scaleFactor: '1.5' });
    expect(recipeSaveBody(d)).toEqual({
      base: { lines: [{ inventoryItemId: 'paneer', qty: 120, unit: 'g' }] },
      options: [
        { optionId: 'large', mode: 'scale', scaleFactor: 1.5 },
        {
          optionId: 'cheese',
          mode: 'add',
          lines: [{ inventoryItemId: 'mozz', qty: 20, unit: 'g' }],
        },
      ],
      stopWhenOut: false,
    });
  });

  it('no base lines = no recipe; full yield sends the override', () => {
    const d = recipeDraftFrom(null, { sizeIds: [], addOnIds: [] });
    expect(recipeSaveBody(d).base).toBeNull();
    const e = recipeDraftFrom(recipe, { sizeIds: [], addOnIds: [] });
    e.lines[0]!.fullYield = true;
    expect(recipeSaveBody(e).base?.lines[0]).toMatchObject({ yieldPctOverride: 100 });
  });

  it('flags a row the server would refuse', () => {
    const d = recipeDraftFrom(recipe, { sizeIds: [], addOnIds: [] });
    const l = d.lines[0]!;
    expect(lineProblem(l)).toBeNull();
    l.qty = '0';
    expect(lineProblem(l)).toMatch(/above 0/);
    l.qty = '1.2345';
    expect(lineProblem(l)).toMatch(/3 decimals/);
  });
});

describe('recipeFingerprint with a half-typed row', () => {
  it('never throws on an empty or partial quantity', async () => {
    const { recipeFingerprint } = await import('../src/index');
    const draft = {
      lines: [{ key: 'k', inventoryItemId: 'i', name: 'Paneer', qty: '', unit: 'g' }],
      sizes: {},
      addOns: {},
      stopWhenOut: true,
    } as never;
    expect(() => recipeFingerprint(draft)).not.toThrow();
  });
});
