import { describe, expect, it } from 'vitest';
import {
  draftCosting,
  draftLineCost,
  draftLineCostText,
  lineDraftFor,
  lineDraftFrom,
  lineProblem,
  recipeDraftFrom,
  recipeSaveBody,
  type InventoryItem,
  type ItemRecipe,
  type RecipeLine,
} from '../src/index';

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

describe('live recipe cost (CQ-27, CE-11)', () => {
  // Milk at ₹60 a litre = ₹0.06 per ml.
  const milk = {
    id: 'milk',
    name: 'Milk',
    kind: 'raw',
    baseUnit: 'ml',
    displayUnit: 'l',
    units: [],
    yieldPct: '100.00',
    isActive: true,
    avgCostBase: '0.060000',
  } as unknown as InventoryItem;

  it('a just-added line costs as soon as a quantity is typed, before any save', () => {
    const l = lineDraftFor(milk);
    expect(draftLineCost(l)).toBe(0);
    l.qty = '150';
    expect(draftLineCostText(l)).toBe('9.00');
    l.unit = 'l';
    l.qty = '0.2';
    expect(draftLineCostText(l)).toBe('12.00');
  });

  it('grosses up for yield unless "Use 100 % here"', () => {
    const l = { ...lineDraftFor(milk), qty: '90', yieldPct: '90.00' };
    expect(draftLineCostText(l)).toBe('6.00');
    expect(draftLineCostText({ ...l, fullYield: true })).toBe('5.40');
  });

  it("a saved line in the ingredient's own unit keeps costing when edited", () => {
    const saved = lineDraftFrom(
      line({
        inventoryItemId: 'milk',
        baseUnit: 'ml',
        qty: '2.000',
        unit: 'Cup',
        qtyBase: '300.000',
        grossBase: '300.000',
        lineCost: '18.00',
        avgCostBase: '0.060000',
      }) as unknown as RecipeLine,
    );
    expect(draftLineCostText(saved)).toBe('18.00');
    saved.qty = '3';
    expect(draftLineCostText(saved)).toBe('27.00');
  });

  it('no cost figure, or a quantity that is not a number: not costed here', () => {
    const l = { ...lineDraftFor({ ...milk, avgCostBase: undefined } as InventoryItem), qty: '1' };
    expect(draftLineCost(l)).toBeNull();
    expect(draftLineCost({ ...lineDraftFor(milk), qty: 'abc' })).toBeNull();
  });

  it('food cost, % of price and margin from the rows as they stand', () => {
    const a = { ...lineDraftFor(milk), qty: '150' };
    const b = {
      ...lineDraftFor({ ...milk, id: 'coffee', avgCostBase: '1.5' }),
      unit: 'ml',
      qty: '18',
    };
    expect(draftCosting([a, b], { price: '120.00', targetPct: 30 })).toEqual({
      foodCost: '36.00',
      foodCostPct: '30.0',
      margin: '84.00',
      high: false,
    });
    expect(draftCosting([a, b], { price: '100', targetPct: 30 })).toMatchObject({
      foodCostPct: '36.0',
      high: true,
    });
    expect(draftCosting([a], { price: 0, targetPct: 30 })).toMatchObject({
      foodCostPct: null,
      high: false,
    });
    expect(draftCosting([], { price: '50', targetPct: 30 })).toMatchObject({ foodCost: '0.00' });
  });

  it('any row that cannot be costed: null, the saved figures stand', () => {
    const a = { ...lineDraftFor(milk), qty: '150' };
    const b = { ...lineDraftFor({ ...milk, avgCostBase: undefined } as InventoryItem), qty: '1' };
    expect(draftCosting([a, b], { price: '120', targetPct: 30 })).toBeNull();
  });
});
