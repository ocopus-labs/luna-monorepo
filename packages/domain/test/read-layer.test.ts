import { describe, expect, it } from 'vitest';
import {
  CATALOG_CHANGE_SCOPES,
  ORDER_PII_FIELDS,
  catalogScopesForSections,
  parseCatalogChanged,
  toPersistedOrder,
  toPersistedOrders,
  toSocketOrder,
  withoutMenuCost,
  withoutMenuItemCost,
} from '../src/read-layer';
import {
  IMAGE_PRESETS,
  IMAGE_PRESET_SPECS,
  allImagePresetTransformations,
  imagePresetTransformation,
} from '../src/media';

const order = {
  id: 'o1',
  orderNumber: 'A-1',
  total: 420,
  customerInfo: { name: 'Asha', phone: '+919800000000' },
  deliveryAddress: { line1: '12 MG Road', pincode: '560001' },
  trackingToken: 'tok_secret',
  customerPhone: '+919800000000',
  customerEmail: 'a@example.com',
  customer: { id: 'c1', name: 'Asha', phone: '+919800000000', email: 'a@example.com' },
  items: [{ id: 'i1', name: 'Dosa' }],
};

describe('order projections', () => {
  it('the socket projection drops contact data and keeps customer id + name', () => {
    const s = toSocketOrder(order) as Record<string, unknown>;
    for (const f of ORDER_PII_FIELDS) expect(s).not.toHaveProperty(f);
    expect(s.customer).toEqual({ id: 'c1', name: 'Asha' });
    expect(s.items).toEqual(order.items);
  });

  it('the persisted projection also drops the customer name', () => {
    const p = toPersistedOrder(order) as Record<string, unknown>;
    for (const f of ORDER_PII_FIELDS) expect(p).not.toHaveProperty(f);
    expect(p.customer).toEqual({ id: 'c1' });
    const json = JSON.stringify(p);
    expect(json).not.toContain('Asha');
    expect(json).not.toContain('9800000000');
    expect(json).not.toContain('example.com');
    expect(json).not.toContain('tok_secret');
    expect(json).not.toContain('560001');
  });

  it('never mutates its input and passes non-objects through', () => {
    const before = JSON.stringify(order);
    toPersistedOrder(order);
    toSocketOrder(order);
    expect(JSON.stringify(order)).toBe(before);
    expect(toPersistedOrder(null)).toBeNull();
    expect(toPersistedOrder('x')).toBe('x');
    const arr = [1];
    expect(toPersistedOrder(arr)).toBe(arr);
  });

  it('projects a list', () => {
    expect(toPersistedOrders([order, order]).every((o) => !('customerInfo' in o))).toBe(true);
  });
});

describe('menu cost projection', () => {
  it('drops legacy ingredients and foodCost from every item', () => {
    const menu = {
      menuVersion: 1,
      items: [
        {
          id: 'm1',
          price: 120,
          foodCost: 40,
          ingredients: [{ inventoryItemId: 'x', costPerUnit: 3 }],
        },
        { id: 'm2', price: 80 },
      ],
    };
    const out = withoutMenuCost(menu);
    expect(JSON.stringify(out)).not.toMatch(/foodCost|costPerUnit|ingredients/);
    expect(out.items[1]).toBe(menu.items[1]);
    expect(menu.items[0]).toHaveProperty('foodCost');
    expect(withoutMenuItemCost(null)).toBeNull();
    expect(withoutMenuCost({ categories: [] })).toEqual({ categories: [] });
  });
});

describe('catalog:changed', () => {
  it('maps blob sections to scopes in canonical order', () => {
    expect(catalogScopesForSections(['posLayout', 'items', 'groups'])).toEqual(['items', 'layout']);
    expect(catalogScopesForSections(['modifierGroups', 'categories'])).toEqual([
      'categories',
      'modifiers',
    ]);
    expect(catalogScopesForSections(['unknown'])).toEqual([]);
  });

  it('parses only well-formed payloads', () => {
    expect(parseCatalogChanged({ businessId: 'b', revision: 3, scopes: ['items', 'nope'] })).toEqual({
      businessId: 'b',
      revision: 3,
      scopes: ['items'],
    });
    expect(parseCatalogChanged({ businessId: 'b' })).toBeNull();
    expect(parseCatalogChanged({ businessId: 'b', revision: Number.NaN })).toBeNull();
    expect(parseCatalogChanged(null)).toBeNull();
    expect(CATALOG_CHANGE_SCOPES).toHaveLength(4);
  });
});

describe('image presets', () => {
  it('has one canonical string per preset and DPR (snapshot)', () => {
    expect(allImagePresetTransformations()).toEqual([
      'c_fill,g_auto,h_64,w_64/f_auto,q_auto',
      'c_fill,g_auto,h_128,w_128/f_auto,q_auto',
      'ar_4:3,c_fill,g_auto,w_240/f_auto,q_auto',
      'ar_4:3,c_fill,g_auto,w_480/f_auto,q_auto',
      'c_fill,g_auto,h_320,w_320/f_auto,q_auto',
      'c_fill,g_auto,h_640,w_640/f_auto,q_auto',
      'c_pad,b_transparent,h_64,w_64/f_auto,q_auto',
      'c_pad,b_transparent,h_128,w_128/f_auto,q_auto',
      'c_fill,g_face,h_64,w_64/f_auto,q_auto',
      'c_fill,g_face,h_128,w_128/f_auto,q_auto',
      'c_fit,w_256/e_grayscale/f_png,q_auto',
      'c_limit,w_1600/f_auto,q_auto',
      'c_limit,w_2400/f_auto,q_auto',
    ]);
  });

  it('caps DPR at 2 and gives print one size', () => {
    expect(imagePresetTransformation('print', 2)).toBe(imagePresetTransformation('print', 1));
    for (const p of IMAGE_PRESETS) {
      const t = imagePresetTransformation(p, 2);
      expect(t).not.toMatch(/dpr_auto|w_auto/);
      expect(IMAGE_PRESET_SPECS[p].w1).toBeGreaterThan(0);
    }
  });
});
