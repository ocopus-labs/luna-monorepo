import {
  BUSINESS_TYPE_CONFIGS,
  FEATURE_REGISTRY,
  getAvailableFeatures,
  getFeatureBySlug,
  getFeatureTypeConfig,
  isValidFeature,
} from './feature-registry';

/**
 * The registry and the per-vertical configs are two lists that must agree.
 *
 * `getAvailableFeatures` returns their *intersection*, so a slug in only one of
 * them is invisible: it cannot be listed in Settings → Features, and
 * `enableFeature` refuses it with "not available for <type> businesses". A
 * backend endpoint gated on that slug with `@RequireBusinessFeature` is then a
 * permanent 403 that no operator can clear.
 *
 * That is exactly how `ai-assistant` shipped in B2 — registered, tier-gated,
 * and absent from every vertical, which left the whole assistant unreachable
 * until someone tried to turn it on. Nothing asserted the two lists agreed, so
 * the full test suite stayed green. These tests are that assertion.
 */
describe('feature registry and vertical configs agree', () => {
  const registrySlugs = new Set(FEATURE_REGISTRY.map((f) => f.slug));
  const verticals = Object.entries(BUSINESS_TYPE_CONFIGS);

  function slugsFor(config: {
    coreFeatures: string[];
    availableFeatures: string[];
  }) {
    return [...config.coreFeatures, ...config.availableFeatures];
  }

  /**
   * Registered but offered to no vertical — and, for now, harmless.
   *
   * Neither slug appears in any `@RequireBusinessFeature(...)`, so nothing is
   * gated on them: they cannot be enabled, but nothing refuses a request when
   * they are not. That is the whole difference from `ai-assistant`, which gated
   * the entire agent controller and was therefore a permanent 403.
   *
   * They are listed here rather than added to every vertical because which
   * verticals may buy ENTERPRISE add-ons is a packaging decision, not a test's
   * to make. **The moment either slug gates an endpoint, delete it from this
   * list** — the test will then fail until the verticals are updated, which is
   * exactly the failure that was missing when the assistant shipped.
   */
  const DORMANT_SLUGS = ['api'];

  it('offers every enforceable registered feature to at least one vertical', () => {
    const offered = new Set(
      verticals.flatMap(([, config]) => slugsFor(config)),
    );
    // A plan-only feature (`full-analytics`) has no toggle, so no vertical
    // offers it: the tier alone grants it.
    const unreachable = [...registrySlugs].filter(
      (slug) =>
        !offered.has(slug) &&
        !DORMANT_SLUGS.includes(slug) &&
        !getFeatureBySlug(slug)?.planOnly,
    );

    // A registered feature no vertical offers is dead weight at best and a
    // permanent 403 at worst.
    expect(unreachable).toEqual([]);
  });

  it('keeps the dormant list honest', () => {
    const offered = new Set(
      verticals.flatMap(([, config]) => slugsFor(config)),
    );

    // A slug that has since been offered must leave the exemption list, or the
    // list slowly becomes a place where real gaps hide.
    expect(DORMANT_SLUGS.filter((slug) => offered.has(slug))).toEqual([]);
    expect(DORMANT_SLUGS.filter((slug) => !registrySlugs.has(slug))).toEqual(
      [],
    );
  });

  it.each(verticals)('only names registered slugs in %s', (_type, config) => {
    const unknown = slugsFor(config).filter((slug) => !registrySlugs.has(slug));

    // The other direction: a typo here silently drops the feature, because the
    // intersection quietly ignores a slug the registry has never heard of.
    expect(unknown).toEqual([]);
  });

  it.each(verticals)('names no slug twice in %s', (_type, config) => {
    const slugs = slugsFor(config);
    expect(slugs).toHaveLength(new Set(slugs).size);
  });

  it.each(verticals)(
    'offers defaultExtras it actually allows in %s',
    (_type, config) => {
      const allowed = new Set(slugsFor(config));
      const undeliverable = config.defaultExtras.filter((s) => !allowed.has(s));

      // A default extra outside the vertical's own list would be enabled at
      // creation and then rejected by `enableFeature` if ever toggled again.
      expect(undeliverable).toEqual([]);
    },
  );

  it('treats every vertical slug as valid', () => {
    for (const [, config] of verticals) {
      for (const slug of slugsFor(config)) {
        expect(isValidFeature(slug)).toBe(true);
      }
    }
  });
});

/**
 * The specific regression: the assistant must be reachable everywhere.
 *
 * It is not a vertical feature — it reaches whatever modules the operator's
 * role already grants, through the generic resource names in
 * `business-adapter.ts` — so there is no business type it does not apply to.
 */
describe('ai-assistant reachability', () => {
  const types = [...Object.keys(BUSINESS_TYPE_CONFIGS), 'an_unrecognised_type'];

  it.each(types)('is offered to %s', (type) => {
    const config = getFeatureTypeConfig(type);
    expect([...config.coreFeatures, ...config.availableFeatures]).toContain(
      'ai-assistant',
    );
  });

  it.each(types)('is listed at GROWTH and PRO for %s', (type) => {
    // Pricing v3: Growth gets a 50-message taster, Pro 1,000.
    for (const tier of ['GROWTH', 'PRO']) {
      const listed = getAvailableFeatures(tier, type).map((f) => f.slug);
      expect(listed).toContain('ai-assistant');
    }
  });

  it.each(types)('is withheld at FREE and STARTER for %s', (type) => {
    // Every message costs the platform provider tokens, so a FREE or STARTER
    // business must not be able to switch it on.
    for (const tier of ['FREE', 'STARTER']) {
      const listed = getAvailableFeatures(tier, type).map((f) => f.slug);
      expect(listed).not.toContain('ai-assistant');
    }
  });

  it('is not on by default anywhere', () => {
    for (const [, config] of Object.entries(BUSINESS_TYPE_CONFIGS)) {
      expect(config.defaultExtras).not.toContain('ai-assistant');
    }
  });
});

/**
 * A label override for a vertical that cannot enable the feature is dead config.
 *
 * `menu` carried `labels: { retail: 'Catalog' }` while `retail` listed the slug
 * in neither `coreFeatures` nor `availableFeatures` — so the override described
 * a screen no retail operator could reach, and the vertical had no catalog at
 * all. It read as deliberate support for retail and was the opposite.
 *
 * This is the same shape as the `ai-assistant` regression above and the
 * business-type drift in `business-types.spec.ts`: a second list that agrees
 * with nothing, staying green because nothing compared them.
 */
describe('per-vertical label overrides are reachable', () => {
  it.each(FEATURE_REGISTRY.filter((f) => Object.keys(f.labels).length > 1))(
    'only overrides $slug for verticals that can enable it',
    (feature) => {
      const overriddenTypes = Object.keys(feature.labels).filter(
        (k) => k !== 'default',
      );

      const unreachable = overriddenTypes.filter((type) => {
        const config = BUSINESS_TYPE_CONFIGS[type];
        // An override naming a type with no config at all is its own bug —
        // `business-types.spec.ts` owns that direction; here it just cannot
        // be reachable.
        if (!config) return true;
        // A plan-only feature has no toggle: the plan alone grants it to
        // every type (pricing v4 `company`), so every type reaches it.
        if (feature.planOnly) return false;
        return ![...config.coreFeatures, ...config.availableFeatures].includes(
          feature.slug,
        );
      });

      expect(unreachable).toEqual([]);
    },
  );
});

/**
 * Every vertical must be able to reach a catalog.
 *
 * `pos` and `orders` are core for all ten types, and neither can ring up
 * anything without a catalog behind it. `retail` and `other` shipped with
 * neither `menu` nor `services` offered, which made their core POS unusable
 * rather than merely limited — and, because the failure is a 403 on a slug the
 * operator cannot enable, unfixable from the UI.
 */
describe('catalog reachability', () => {
  const CATALOG_SLUGS = ['menu', 'services'];
  const types = Object.keys(BUSINESS_TYPE_CONFIGS);

  it.each(types)('offers %s a catalog it can enable', (type) => {
    const config = BUSINESS_TYPE_CONFIGS[type];
    const offered = [...config.coreFeatures, ...config.availableFeatures];

    expect(CATALOG_SLUGS.filter((slug) => offered.includes(slug))).not.toEqual(
      [],
    );
  });

  it.each(types)('gates %s on exactly one catalog slug', (type) => {
    // Both would be ambiguous: the frontend resolves ONE slug per vertical
    // (`catalogFeatureSlug` in frontend/src/lib/utils/catalog.ts) and routes
    // `/menu` and `/services` at the same pages. A vertical offering both would
    // have a reachable catalog and an unreachable duplicate in the nav.
    const config = BUSINESS_TYPE_CONFIGS[type];
    const offered = [...config.coreFeatures, ...config.availableFeatures];

    expect(CATALOG_SLUGS.filter((slug) => offered.includes(slug))).toHaveLength(
      1,
    );
  });
});

describe('kitchen display reachability', () => {
  // Every food vertical sends tickets to a kitchen or a bar; leaving one out
  // made `/kitchen-display` unreachable there (decision 2026-10-07).
  it.each(['restaurant', 'cafe', 'bar', 'food_truck'])(
    'is offered to %s on PRO',
    (type) => {
      expect(getAvailableFeatures('PRO', type).map((f) => f.slug)).toContain(
        'kds',
      );
      expect(
        getAvailableFeatures('FREE', type).map((f) => f.slug),
      ).not.toContain('kds');
    },
  );
});

describe('dine-in follows enabled features, not the type (PRD 05 TBL-FR-01)', () => {
  // Every food vertical may turn on the whole dine-in surface; the type only
  // sets the defaults. A food truck with a few tables, or a bar taking
  // bookings, must be able to enable them.
  it.each(['restaurant', 'cafe', 'bar', 'food_truck'])(
    'offers tables, reservations and qr-ordering to %s',
    (type) => {
      // QR ordering is a STARTER feature (plans v2); the type still offers it.
      const offered = getAvailableFeatures('STARTER', type).map((f) => f.slug);
      expect(offered).toEqual(
        expect.arrayContaining(['tables', 'reservations', 'qr-ordering']),
      );
    },
  );
});

/**
 * Pricing v3 P1: the new slugs, their tiers and how they reach (or never
 * reach) `enabledFeatures`. No gate reads them yet; P4 adds the gates.
 */
describe('pricing v3 registry', () => {
  const tierOf = (slug: string) => getFeatureBySlug(slug)?.minimumTier;
  const FOOD = ['restaurant', 'cafe', 'bar', 'food_truck'];

  it('puts every new and moved slug on its approved tier', () => {
    expect({
      'online-ordering': tierOf('online-ordering'),
      'online-bookings': tierOf('online-bookings'),
      reviews: tierOf('reviews'),
      'guest-page-themes': tierOf('guest-page-themes'),
      attendance: tierOf('attendance'),
      'ai-assistant': tierOf('ai-assistant'),
      'white-label': tierOf('white-label'),
      'lan-hub': tierOf('lan-hub'),
      'accounting-integrations': tierOf('accounting-integrations'),
      'inventory-automation': tierOf('inventory-automation'),
      'priority-support': tierOf('priority-support'),
      franchise: tierOf('franchise'),
      'custom-domain': tierOf('custom-domain'),
      api: tierOf('api'),
      delivery: tierOf('delivery'),
    }).toEqual({
      'online-ordering': 'STARTER',
      'online-bookings': 'STARTER',
      reviews: 'STARTER',
      'guest-page-themes': 'STARTER',
      attendance: 'GROWTH',
      'ai-assistant': 'GROWTH',
      'white-label': 'PRO',
      'lan-hub': 'PRO',
      'accounting-integrations': 'PRO',
      'inventory-automation': 'PRO',
      'priority-support': 'PRO',
      franchise: 'ENTERPRISE',
      'custom-domain': 'ENTERPRISE',
      api: 'ENTERPRISE',
      delivery: 'GROWTH',
    });
  });

  it('never lets a vertical offer, default or list a plan-only slug', () => {
    // A plan-only feature has no toggle: it is never in `enabledFeatures`,
    // so the expiry trim and `enableFeature` never see one.
    const planOnly = FEATURE_REGISTRY.filter((f) => f.planOnly).map(
      (f) => f.slug,
    );
    for (const [, config] of Object.entries(BUSINESS_TYPE_CONFIGS)) {
      const listed = [
        ...config.coreFeatures,
        ...config.availableFeatures,
        ...config.defaultExtras,
      ];
      expect(listed.filter((s) => planOnly.includes(s))).toEqual([]);
    }
    for (const tier of ['FREE', 'STARTER', 'GROWTH', 'PRO', 'ENTERPRISE']) {
      for (const type of Object.keys(BUSINESS_TYPE_CONFIGS)) {
        const listed = getAvailableFeatures(tier, type).map((f) => f.slug);
        expect(listed.filter((s) => planOnly.includes(s))).toEqual([]);
      }
    }
  });

  it.each(FOOD)(
    'offers the guest channels to %s from STARTER, not on FREE',
    (type) => {
      const starter = getAvailableFeatures('STARTER', type).map((f) => f.slug);
      expect(starter).toEqual(
        expect.arrayContaining([
          'online-ordering',
          'online-bookings',
          'reviews',
        ]),
      );
      const free = getAvailableFeatures('FREE', type).map((f) => f.slug);
      expect(free).not.toContain('online-ordering');
      expect(free).not.toContain('reviews');
    },
  );

  it.each(['restaurant', 'cafe', 'food_truck'])(
    'starts a new %s with online ordering and reviews on',
    (type) => {
      expect(getFeatureTypeConfig(type).defaultExtras).toEqual(
        expect.arrayContaining(['online-ordering', 'reviews']),
      );
    },
  );

  it('marks the guest channels planDecides (kept by the trim below tier)', () => {
    expect(
      FEATURE_REGISTRY.filter((f) => f.planDecides)
        .map((f) => f.slug)
        .sort(),
    ).toEqual(['online-bookings', 'online-ordering', 'reviews']);
  });
});
