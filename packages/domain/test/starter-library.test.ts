import { describe, expect, it } from 'vitest';
import {
  BUSINESS_TYPES,
  GST_INDIA_RATES,
  MENU_TRANSLATION_LIMITS,
  STARTER_GST_SOURCES,
  STARTER_LIBRARY,
  STARTER_LIBRARY_MAX_ITEMS,
  STARTER_LIBRARY_VERSION,
  STARTER_NOTES,
  STARTER_PACK_IDS,
  STARTER_UNITS,
  STARTER_VALUE_RULES,
  catalogItemNeedsPrice,
  offersStarterLibrary,
  currentTaxRuleSet,
  evaluateTaxRules,
  matchesTaxRule,
  pricedLeavesNeedsPrice,
  starterEntry,
  starterName,
  starterPacksFor,
  starterStyleCode,
  starterTranslations,
} from '../src';

/**
 * RX-71: the starter library is a money-path input (every item it creates
 * carries its HSN and GST rate), so its data is held to the rules here.
 */
const items = STARTER_LIBRARY.flatMap((p) => p.items.map((item) => ({ pack: p, item })));
const RULES = currentTaxRuleSet('gst_india')!;
const DEVANAGARI = /[ऀ-ॿ]/;

// 2202 99 holds both fruit drinks (5%) and caffeinated drinks (40%); the
// 8-digit lines were renumbered by 1/2026-CT(Rate), so the library keeps
// 6 digits there (docs/tax/starter-library-gst.md §5).
const KNOWN_SPLIT = new Set(['220299']);
const flatRated = () => items.filter(({ item }) => !item.valueRule && !KNOWN_SPLIT.has(item.hsn));

/** HSN codes whose items carry more than one rate (a loose good's Nil twin aside). */
function hsnRateSplits(): string[] {
  const looseTwins = new Set(
    items.filter(({ item }) => item.note === 'loose-nil').map(({ item }) => item.hsn),
  );
  const byHsn = new Map<string, Set<number>>();
  for (const { item } of flatRated()) {
    const looseTwin = item.gst === 0 && looseTwins.has(item.hsn);
    if (!looseTwin) byHsn.set(item.hsn, (byHsn.get(item.hsn) ?? new Set()).add(item.gst));
  }
  return [...byHsn].filter(([, rates]) => rates.size > 1).map(([h]) => h);
}

/** A shorter code prefixing another item's code at a different rate (a future prefix rule would re-rate both). */
function hsnPrefixClashes(): string[] {
  const flat = flatRated().map(({ item }) => item);
  return flat.flatMap((a) =>
    flat
      .filter((b) => b.hsn !== a.hsn && b.hsn.startsWith(a.hsn) && b.gst !== a.gst)
      .map((b) => `${a.id} ${a.hsn} / ${b.id} ${b.hsn}`),
  );
}

describe('starter library: shape', () => {
  it('is versioned and has every pack once', () => {
    expect(STARTER_LIBRARY_VERSION).toBeGreaterThanOrEqual(1);
    expect(STARTER_LIBRARY.map((p) => p.id).sort()).toEqual([...STARTER_PACK_IDS].sort());
  });

  // CQ-17b: the Indian restaurant pack took it past 300; one request is per pack.
  it('holds about 150–350 items, and no pack is bigger than one request', () => {
    expect(items.length).toBeGreaterThanOrEqual(150);
    expect(items.length).toBeLessThanOrEqual(350);
    for (const p of STARTER_LIBRARY) expect(p.items.length).toBeLessThanOrEqual(STARTER_LIBRARY_MAX_ITEMS);
  });

  it('ids are unique across the library and prefixed by their pack', () => {
    const ids = items.map(({ item }) => item.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const { pack, item } of items) {
      expect(item.id.startsWith(`${pack.id}.`), item.id).toBe(true);
      expect(starterEntry(item.id)?.item).toBe(item);
    }
    expect(starterEntry('kirana.nope')).toBeNull();
  });

  it('has no duplicate item names within a pack (case-insensitive, any language)', () => {
    for (const p of STARTER_LIBRARY) {
      for (const key of ['name', 'hi', 'mr'] as const) {
        const names = p.items.map((i) => i[key].trim().toLowerCase());
        const dupes = names.filter((n, i) => names.indexOf(n) !== i);
        expect(dupes, `${p.id} ${key}`).toEqual([]);
      }
    }
  });

  it('categories are unique, used, and every item names one', () => {
    for (const p of STARTER_LIBRARY) {
      const keys = p.categories.map((c) => c.key);
      expect(new Set(keys).size, p.id).toBe(keys.length);
      const names = p.categories.map((c) => c.name.toLowerCase());
      expect(new Set(names).size, p.id).toBe(names.length);
      for (const c of p.categories) {
        expect(p.items.some((i) => i.category === c.key), `${p.id}.${c.key} is empty`).toBe(true);
      }
      for (const i of p.items) expect(keys, i.id).toContain(i.category);
    }
  });

  it('names are present in en, hi and mr within the catalog limits', () => {
    const named = [
      ...STARTER_LIBRARY,
      ...STARTER_LIBRARY.flatMap((p) => p.categories),
      ...items.map(({ item }) => item),
    ];
    for (const n of named) {
      expect(n.name.trim(), JSON.stringify(n)).not.toBe('');
      expect(n.name.length).toBeLessThanOrEqual(MENU_TRANSLATION_LIMITS.name);
      for (const t of [n.hi, n.mr]) {
        expect(t, n.name).toMatch(DEVANAGARI);
        expect(t.length).toBeLessThanOrEqual(MENU_TRANSLATION_LIMITS.name);
      }
    }
  });
});

describe('starter library: tax data (money path)', () => {
  it('every HSN/SAC is 4, 6 or 8 digits', () => {
    for (const { item } of items) {
      // CQ-18: at least 6 digits, so an e-invoice (AATO above Rs 5 crore) can use it as is.
      expect(item.hsn, item.id).toMatch(/^\d{6,8}$/);
      expect(item.hsn.length % 2, item.id).toBe(0);
    }
  });

  it('every rate is a GST rate in force (and the library uses only 0, 5, 18, 40)', () => {
    for (const { item } of items) {
      expect(GST_INDIA_RATES as readonly number[], item.id).toContain(item.gst);
      expect([0, 5, 18, 40], item.id).toContain(item.gst);
      expect([12, 28], item.id).not.toContain(item.gst);
    }
  });

  it('one HSN code means one rate, except loose vs packed and the documented 2202 99 split', () => {
    expect(hsnRateSplits()).toEqual([]);
    expect(hsnPrefixClashes()).toEqual([]);
  });

  it('every item cites a source group, and every source group is used', () => {
    const used = new Set(items.map(({ item }) => item.source));
    for (const { item } of items) expect(STARTER_GST_SOURCES[item.source], item.id).toBeDefined();
    expect([...Object.keys(STARTER_GST_SOURCES)].filter((k) => !used.has(k))).toEqual([]);
    for (const s of Object.values(STARTER_GST_SOURCES)) {
      expect(s.basis.trim()).not.toBe('');
      expect(s.url).toMatch(/^https:\/\//);
    }
  });

  it('a value-rated item is exactly an item the tax-rule engine re-rates', () => {
    for (const { item } of items) {
      const ruled = RULES.rules.some((r) => matchesTaxRule(r, { hsn: item.hsn }));
      expect(!!item.valueRule, `${item.id} (${item.hsn})`).toBe(ruled);
      if (!item.valueRule) continue;
      const rule = STARTER_VALUE_RULES[item.valueRule];
      expect(item.gst, item.id).toBe(rule.low);
      // The engine agrees with the rule's two sides, from 22 Sep 2025.
      const at = (value: number) =>
        evaluateTaxRules(
          RULES,
          { hsn: item.hsn, configuredRate: item.gst, quantity: 1, taxableValue: value },
          '2025-09-22',
        ).rate;
      expect(at(rule.threshold), item.id).toBe(rule.low);
      expect(at(rule.threshold + 0.01), item.id).toBe(rule.high);
    }
  });

  it('footwear uses the per-pair rule and garments the per-piece one', () => {
    for (const { item } of items) {
      if (!item.valueRule) continue;
      const footwear = /^640[1-5]/.test(item.hsn);
      expect(item.valueRule, item.id).toBe(footwear ? 'footwear-2500' : 'apparel-2500');
    }
  });

  it('notes are known and consistent with the rate', () => {
    for (const { item } of items) {
      if (!item.note) continue;
      expect(STARTER_NOTES as readonly string[]).toContain(item.note);
      if (item.note === 'loose-nil') expect(item.gst, item.id).toBe(5);
      if (item.note === 'no-itc') {
        expect(item.hsn, item.id).toMatch(/^9963/);
        expect(item.gst, item.id).toBe(5);
      }
    }
    // Every restaurant service carries the no-ITC note.
    for (const { item } of items.filter(({ item }) => item.hsn.startsWith('9963'))) {
      expect(item.note, item.id).toBe('no-itc');
    }
  });

  // Spot checks of GST 2.0 (Notification 9/2025-CT(Rate), 10/2025-CT(Rate)).
  it.each([
    ['kirana.milk-1l', 0],
    ['kirana.paneer-200g', 0],
    ['kirana.bread-white', 0],
    ['kirana.ghee-1l', 5],
    ['kirana.glucose-biscuits', 5],
    ['kirana.instant-coffee-50g', 5],
    ['kirana.bath-soap', 5],
    ['kirana.detergent-1kg', 18],
    ['kirana.cola-750ml', 40],
    ['pharmacy.paracetamol-500', 5],
    ['pharmacy.thermometer', 5],
    ['cafe.cappuccino', 5],
    ['electronics.led-tv-43', 18],
    ['stationery.pencils', 0],
  ])('%s is %d%%', (id, rate) => {
    expect(starterEntry(id)?.item.gst).toBe(rate);
  });
});

describe('starter library: units and variants', () => {
  it('units are known; weight and volume follow kg and litre', () => {
    for (const { item } of items) {
      expect(STARTER_UNITS as readonly string[], item.id).toContain(item.unit);
      expect(item.soldBy, item.id).toBe(
        item.unit === 'kg' ? 'weight' : item.unit === 'l' ? 'volume' : 'unit',
      );
    }
  });

  it('variant axes are apparel only, non-empty and without repeats', () => {
    for (const { pack, item } of items) {
      if (!item.axes) continue;
      expect(pack.id, item.id).toBe('apparel');
      expect(item.axes.length).toBeGreaterThan(0);
      for (const axis of item.axes) {
        expect(axis.values.length, item.id).toBeGreaterThan(1);
        expect(new Set(axis.values).size, item.id).toBe(axis.values.length);
      }
    }
  });

  it('style codes are short, upper case and unique within the apparel pack', () => {
    const codes = items
      .filter(({ item }) => item.axes)
      .map(({ item }) => starterStyleCode(item));
    for (const c of codes) expect(c).toMatch(/^[A-Z0-9]{1,12}$/);
    expect(new Set(codes).size).toBe(codes.length);
  });
});

describe('starter library: who sees what', () => {
  it('offers a pack list for every business type (service verticals get none)', () => {
    for (const type of Object.values(BUSINESS_TYPES)) {
      const packs = starterPacksFor(type);
      for (const p of packs) expect(STARTER_PACK_IDS as readonly string[]).toContain(p);
      expect(new Set(packs).size).toBe(packs.length);
    }
    expect(starterPacksFor('salon')).toEqual([]);
    expect(starterPacksFor('gym')).toEqual([]);
    expect(starterPacksFor(null)).toEqual([]);
  });

  it('a shop opens on its own pack', () => {
    expect(starterPacksFor('retail', 'clothing')[0]).toBe('apparel');
    expect(starterPacksFor('retail', 'grocery')[0]).toBe('kirana');
    expect(starterPacksFor('retail', 'electronics')[0]).toBe('electronics');
    expect(starterPacksFor('retail', 'general')[0]).toBe('kirana');
    expect(starterPacksFor('retail', null)).toContain('pharmacy');
    expect(starterPacksFor('cafe')).toEqual(['cafe', 'restaurant']);
    // CQ-17b: a restaurant opens on Indian restaurant dishes, not cafe drinks.
    expect(starterPacksFor('restaurant')).toEqual(['restaurant', 'cafe']);
    expect(starterPacksFor('bar')[0]).toBe('cafe');
    expect(starterPacksFor('clinic')).toEqual(['pharmacy']);
  });

  it('is offered only to a rupee business with a pack', () => {
    expect(offersStarterLibrary({ type: 'retail', currency: 'INR' })).toBe(true);
    expect(offersStarterLibrary({ type: 'cafe' })).toBe(true);
    expect(offersStarterLibrary({ type: 'retail', currency: 'AED' })).toBe(false);
    expect(offersStarterLibrary({ type: 'salon', currency: 'INR' })).toBe(false);
  });

  it('names and translations come out as an item stores them', () => {
    const { item } = starterEntry('kirana.toor-dal-1kg')!;
    expect(starterTranslations(item)).toEqual({
      hi: { name: 'तूर दाल 1 किलो' },
      mr: { name: 'तूर डाळ 1 किलो' },
    });
    expect(starterName(item, 'mr')).toBe('तूर डाळ 1 किलो');
    expect(starterName(item, 'en-IN')).toBe('Toor dal 1 kg');
  });
});

describe('needs a price', () => {
  it('is ₹0 and hidden, nothing else', () => {
    expect(catalogItemNeedsPrice({ price: 0, isAvailable: false })).toBe(true);
    expect(catalogItemNeedsPrice({ price: '0.0000', isAvailable: false })).toBe(true);
    expect(catalogItemNeedsPrice({ price: 0, isAvailable: true })).toBe(false);
    expect(catalogItemNeedsPrice({ price: 0 })).toBe(false);
    expect(catalogItemNeedsPrice({ price: 120, isAvailable: false })).toBe(false);
    expect(catalogItemNeedsPrice({ price: 'abc', isAvailable: false })).toBe(false);
  });

  it('a price above zero takes the item out of it unless availability is set too', () => {
    const waiting = { price: 0, isAvailable: false };
    expect(pricedLeavesNeedsPrice(waiting, { price: 99 })).toBe(true);
    expect(pricedLeavesNeedsPrice(waiting, { price: 0 })).toBe(false);
    expect(pricedLeavesNeedsPrice(waiting, { price: 99, isAvailable: false })).toBe(false);
    expect(pricedLeavesNeedsPrice(waiting, {})).toBe(false);
    expect(pricedLeavesNeedsPrice({ price: 50, isAvailable: false }, { price: 99 })).toBe(false);
  });
});
