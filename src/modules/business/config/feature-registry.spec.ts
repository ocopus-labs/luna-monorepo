import {
  BUSINESS_TYPE_CONFIGS,
  FEATURE_REGISTRY,
  getAvailableFeatures,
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
  const DORMANT_SLUGS = ['api', 'white-label'];

  it('offers every enforceable registered feature to at least one vertical', () => {
    const offered = new Set(
      verticals.flatMap(([, config]) => slugsFor(config)),
    );
    const unreachable = [...registrySlugs].filter(
      (slug) => !offered.has(slug) && !DORMANT_SLUGS.includes(slug),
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

  it.each(types)('is listed at PRO for %s', (type) => {
    const listed = getAvailableFeatures('PRO', type).map((f) => f.slug);
    expect(listed).toContain('ai-assistant');
  });

  it.each(types)('is withheld at FREE for %s', (type) => {
    // PRO-tier: every message costs the platform provider tokens, so a FREE
    // business must not be able to switch it on.
    const listed = getAvailableFeatures('FREE', type).map((f) => f.slug);
    expect(listed).not.toContain('ai-assistant');
  });

  it('is not on by default anywhere', () => {
    for (const [, config] of Object.entries(BUSINESS_TYPE_CONFIGS)) {
      expect(config.defaultExtras).not.toContain('ai-assistant');
    }
  });
});
