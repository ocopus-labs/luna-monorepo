// class-validator decorators need the metadata polyfill. Nest loads it in
// main.ts; jest has no setupFiles, and this is the first spec to validate a DTO.
import 'reflect-metadata';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import {
  BUSINESS_TYPES,
  isValidBusinessType,
} from 'src/modules/business/config/business-types.config';
import { CreateMenuItemDto } from '../dto/menu-item.dto';
import { DEFAULT_CATEGORIES, getDefaultCategories } from './default-categories';
import { MENU_TEMPLATES, getTemplatesForBusinessType } from './menu-templates';

/**
 * Starter categories are per-vertical config, so they drift the same way every
 * other per-vertical map did. This map carried a `hotel` key for a type nobody
 * can create, and had no entry for `food_truck` or `other`.
 *
 * Missing is the dangerous direction and it is silent: `getDefaultCategories`
 * falls back to restaurant, so the vertical is seeded with Appetizers and Main
 * Course and nothing reports a problem. A salon owner just finds a food menu.
 *
 * Same shape as `business-types.spec.ts` and `feature-registry.spec.ts`.
 */
describe('default catalog categories', () => {
  const canonical = Object.values(BUSINESS_TYPES);

  it('has an entry for every canonical business type', () => {
    const missing = canonical.filter((t) => !(t in DEFAULT_CATEGORIES));
    expect(missing).toEqual([]);
  });

  it('has no entry for a type that cannot be created', () => {
    const extra = Object.keys(DEFAULT_CATEGORIES).filter(
      (t) => !isValidBusinessType(t),
    );
    expect(extra).toEqual([]);
  });

  it('resolves every canonical type without hitting the restaurant fallback', () => {
    for (const type of canonical) {
      expect(getDefaultCategories(type)).toBe(DEFAULT_CATEGORIES[type]);
    }
  });

  it('falls back to restaurant for an unrecognised type', () => {
    // Legacy rows only — the create DTO rejects unknown types.
    expect(getDefaultCategories('speakeasy')).toBe(
      DEFAULT_CATEGORIES.restaurant,
    );
  });

  it('gives every vertical non-empty, uniquely-named categories', () => {
    for (const type of canonical) {
      const categories = DEFAULT_CATEGORIES[type];
      expect(categories.length).toBeGreaterThan(0);
      const names = categories.map((c) => c.name);
      expect(new Set(names).size).toBe(names.length);
      for (const c of categories) {
        expect(c.name).toBeTruthy();
        expect(c.description).toBeTruthy();
      }
    }
  });

  it('does not seed a service vertical with food categories', () => {
    // The exact bug the fallback caused: salon inheriting the restaurant menu.
    const foodGiveaways = ['Appetizers', 'Main Course', 'Desserts'];
    for (const type of ['salon', 'spa', 'clinic', 'gym']) {
      const names = DEFAULT_CATEGORIES[type].map((c) => c.name);
      expect(names.filter((n) => foodGiveaways.includes(n))).toEqual([]);
    }
  });
});

describe('service catalog seed templates', () => {
  it('resolves a template for the service verticals', () => {
    for (const type of ['salon', 'gym']) {
      const keys = getTemplatesForBusinessType(type);
      expect(keys.length).toBeGreaterThan(0);
      for (const key of keys) {
        expect(MENU_TEMPLATES[key]).toBeDefined();
      }
    }
  });

  it('gives every seeded salon service a booking duration', () => {
    // Without this a seeded salon has a catalog that cannot be scheduled —
    // every service would need a duration typed in by hand before the
    // appointments work in Phase 2 can offer a single slot.
    const salon = MENU_TEMPLATES.salon;
    const items = salon.categories.flatMap((c) => c.items);
    expect(items.length).toBeGreaterThan(0);

    const withoutDuration = items
      .filter((i) => !i.durationMinutes)
      .map((i) => i.name);
    expect(withoutDuration).toEqual([]);

    for (const item of items) {
      expect(item.durationMinutes).toBeGreaterThan(0);
      expect(item.durationMinutes).toBeLessThanOrEqual(1440);
    }
  });

  it('leaves food templates without service durations', () => {
    // durationMinutes is meaningless for a plate of food; preparationTime is
    // the field that vertical uses. Asserting the split so a future bulk edit
    // does not blur them.
    const foodItems = ['indian', 'italian', 'cafe', 'bar']
      .filter((k) => MENU_TEMPLATES[k])
      .flatMap((k) => MENU_TEMPLATES[k].categories.flatMap((c) => c.items));
    expect(foodItems.length).toBeGreaterThan(0);
    expect(foodItems.filter((i) => i.durationMinutes !== undefined)).toEqual(
      [],
    );
  });
});

describe('CreateMenuItemDto service fields', () => {
  const base = { name: 'Balayage', price: 3500, categoryId: 'cat-1' };

  async function errorsFor(extra: Record<string, unknown>) {
    const dto = plainToInstance(CreateMenuItemDto, { ...base, ...extra });
    const errors = await validate(dto);
    return errors.map((e) => e.property);
  }

  it('accepts a service with duration, buffers and eligible staff', async () => {
    expect(
      await errorsFor({
        durationMinutes: 150,
        bufferBeforeMinutes: 10,
        bufferAfterMinutes: 15,
        eligibleStaffIds: ['bu-1', 'bu-2'],
      }),
    ).toEqual([]);
  });

  it('accepts a plain product with no service fields', async () => {
    // Services share the catalog with retail goods; the fields must stay optional.
    expect(await errorsFor({})).toEqual([]);
  });

  it('rejects a negative duration', async () => {
    expect(await errorsFor({ durationMinutes: -30 })).toContain(
      'durationMinutes',
    );
  });

  it('rejects a duration longer than a day', async () => {
    expect(await errorsFor({ durationMinutes: 1441 })).toContain(
      'durationMinutes',
    );
  });

  it('rejects an implausible changeover buffer', async () => {
    expect(await errorsFor({ bufferAfterMinutes: 481 })).toContain(
      'bufferAfterMinutes',
    );
  });

  it('rejects non-string staff ids', async () => {
    expect(await errorsFor({ eligibleStaffIds: [42] })).toContain(
      'eligibleStaffIds',
    );
  });
});
