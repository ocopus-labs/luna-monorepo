import { RESOURCE_LABELS } from 'src/lib/auth/business-adapter';
import {
  BUSINESS_TYPES,
  BUSINESS_TYPE_CONFIG,
  RESTAURANT_SUBTYPES,
  isValidBusinessType,
} from './business-types.config';
import {
  BUSINESS_TYPE_CONFIGS,
  getFeatureTypeConfig,
} from './feature-registry';

/**
 * A business type is declared in four places and every one of them has to
 * agree. Nothing enforced that, and all four had drifted apart:
 *
 *   - `BUSINESS_TYPE_CONFIG` (here)          — had no `spa` entry at all
 *   - `BUSINESS_TYPE_CONFIGS` (registry)     — had no `other`; had a `food_truck`
 *                                              the create DTO rejected
 *   - `RESOURCE_LABELS` (business-adapter)   — had a `hotel` nobody could create,
 *                                              and no `bar` or `retail`
 *   - `VALID_BUSINESS_TYPES` (frontend repo) — had four of the ten types, which
 *                                              made salon/spa/gym/clinic
 *                                              businesses unreachable: they were
 *                                              created fine, then the layout
 *                                              redirected their owner to `/` from
 *                                              every page of their own tenant
 *
 * All of these now live in `@ocopus/domain`, which the web app imports too, so
 * the old frontend copy (and its `check-business-types.mjs`) is gone. The same
 * checks run in `packages/domain/test/parity.test.ts`; these keep proving the
 * API's re-export shims expose the shared lists.
 *
 * Sibling of `feature-registry.spec.ts`, which asserts the *feature* lists
 * agree. Same failure mode, one layer up.
 */
describe('business types are consistent across the backend', () => {
  const canonical = Object.values(BUSINESS_TYPES);

  it('declares a unique, non-empty canonical list', () => {
    expect(canonical.length).toBeGreaterThan(0);
    expect(new Set(canonical).size).toBe(canonical.length);
  });

  describe('BUSINESS_TYPE_CONFIG (labels, subtypes, marketing copy)', () => {
    it('has an entry for every canonical type', () => {
      const missing = canonical.filter((t) => !(t in BUSINESS_TYPE_CONFIG));
      // A type users can create but that has no config renders with no label
      // and no subtypes on the signup screen. `spa` was in this state.
      expect(missing).toEqual([]);
    });

    it('has no entry for a type that cannot be created', () => {
      const extra = Object.keys(BUSINESS_TYPE_CONFIG).filter(
        (t) => !isValidBusinessType(t),
      );
      expect(extra).toEqual([]);
    });

    it('gives every type a label and a description', () => {
      for (const type of canonical) {
        const config = BUSINESS_TYPE_CONFIG[type];
        expect(config.label).toBeTruthy();
        expect(config.description).toBeTruthy();
      }
    });
  });

  describe('feature-registry BUSINESS_TYPE_CONFIGS (which features a vertical gets)', () => {
    it('has an entry for every canonical type', () => {
      const missing = canonical.filter((t) => !(t in BUSINESS_TYPE_CONFIGS));
      // Missing here is silent: `getFeatureTypeConfig` falls back to
      // DEFAULT_CONFIG, so the vertical gets a feature set nobody chose for it
      // and no error is raised. `other` was in this state.
      expect(missing).toEqual([]);
    });

    it('has no entry for a type that cannot be created', () => {
      const extra = Object.keys(BUSINESS_TYPE_CONFIGS).filter(
        (t) => !isValidBusinessType(t),
      );
      // Dead vertical config reads like a working feature. `food_truck` sat
      // here for months while the create DTO rejected the value outright.
      expect(extra).toEqual([]);
    });

    it('resolves every canonical type without hitting the fallback', () => {
      for (const type of canonical) {
        expect(getFeatureTypeConfig(type)).toBe(BUSINESS_TYPE_CONFIGS[type]);
      }
    });
  });

  describe('business-adapter RESOURCE_LABELS (team permissions screen)', () => {
    it('has an entry for every canonical type', () => {
      const missing = canonical.filter((t) => !(t in RESOURCE_LABELS));
      // Missing here shows raw generic names — "operations", "catalog" — to
      // that vertical's owner. `bar` and `retail` were in this state.
      expect(missing).toEqual([]);
    });

    it('has no entry for a type that cannot be created', () => {
      const extra = Object.keys(RESOURCE_LABELS).filter(
        (t) => !isValidBusinessType(t),
      );
      // `hotel` lived here alone, in no other list, creatable by nobody.
      expect(extra).toEqual([]);
    });

    it('labels the same set of generic resources for every type', () => {
      const expected = Object.keys(RESOURCE_LABELS.restaurant).sort();
      for (const type of canonical) {
        expect(Object.keys(RESOURCE_LABELS[type]).sort()).toEqual(expected);
      }
    });
  });

  describe('subtypes do not restate a top-level type', () => {
    it('keeps restaurant subtypes distinct from business types', () => {
      // `food-truck` was a restaurant subtype *and* `food_truck` was a
      // registry vertical — one idea, two spellings, where only the subtype
      // was reachable and only the vertical had a tailored feature set.
      // Subtypes are presentation only; nothing keys features off them, so a
      // subtype that shadows a real type quietly loses that feature set.
      const normalise = (s: string) => s.replace(/[-_]/g, '');
      const typeNames = new Set(canonical.map(normalise));
      const collisions = Object.values(RESTAURANT_SUBTYPES).filter((s) =>
        typeNames.has(normalise(s)),
      );
      expect(collisions).toEqual([]);
    });
  });
});
