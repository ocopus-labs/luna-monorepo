import { Reflector } from '@nestjs/core';
import { getFeatureBySlug } from '@ocopus/domain';
import { BUSINESS_FEATURE_KEY } from 'src/lib/common/decorators/require-business-feature.decorator';
import { ALLOW_GRACE_WRITES_KEY } from 'src/lib/common/decorators/allow-grace-writes.decorator';
import { OnlineOrderController } from 'src/modules/customer-order/online-order.controller';
import { OnlineBookingSettingsController } from 'src/modules/online-booking/online-booking.controller';
import { ReviewController } from 'src/modules/review/review.controller';
import { TeamController } from 'src/modules/team/team.controller';
import { ScheduleController } from 'src/modules/schedule/schedule.controller';
import { DeviceController } from 'src/modules/device/device.controller';
import { PurchaseOrderController } from 'src/modules/purchase-order/purchase-order.controller';
import { PredictionController } from 'src/modules/analytics/predictions/prediction.controller';
import { assertAccountingProviderAllowed } from 'src/modules/accounting/accounting.service';

/**
 * Pricing v3 P4: the staff-side gates are `@RequireBusinessFeature` metadata
 * read by the global FeatureAccessGuard (and by the capability manifest).
 * This pins which routes carry which slug, the way the guard resolves it
 * (handler over class).
 */
const reflector = new Reflector();
type Ctor = { prototype: Record<string, unknown> } & (new (
  ...a: never[]
) => unknown);
const feature = (ctrl: Ctor, method: string) => {
  const v = reflector.getAllAndOverride<string | string[] | undefined>(
    BUSINESS_FEATURE_KEY,
    [ctrl.prototype[method] as never, ctrl as never],
  );
  return Array.isArray(v) ? v.join('|') : v;
};
const graceWrites = (ctrl: Ctor, method: string) =>
  reflector.getAllAndOverride<unknown>(ALLOW_GRACE_WRITES_KEY, [
    ctrl.prototype[method] as never,
    ctrl as never,
  ]);

describe('pricing v3 P4 staff gates (decorator wiring)', () => {
  it.each<[string, Ctor, string, string | undefined]>([
    // 3.1: saving needs the plan; reading stays open for the upsell card.
    [
      'online ordering settings PUT',
      OnlineOrderController as never,
      'updateOnlineOrderingSettings',
      'online-ordering',
    ],
    [
      'online ordering settings GET',
      OnlineOrderController as never,
      'getOnlineOrderingSettings',
      undefined,
    ],
    // 3.3
    [
      'online booking settings PUT',
      OnlineBookingSettingsController as never,
      'update',
      'online-bookings',
    ],
    [
      'online booking settings GET',
      OnlineBookingSettingsController as never,
      'get',
      'reservations',
    ],
    // 3.4: staff review routes; delivery feedback stays as it was.
    ['reviews: dish list', ReviewController as never, 'adminList', 'reviews'],
    [
      'reviews: delivery feedback',
      ReviewController as never,
      'deliveryFeedback',
      undefined,
    ],
    // 3.7
    ['clock-in', TeamController as never, 'clockIn', 'attendance'],
    ['clock-out', TeamController as never, 'clockOut', 'attendance'],
    [
      'current shift (reads stay)',
      TeamController as never,
      'getCurrentShift',
      'team',
    ],
    [
      'overtime report',
      ScheduleController as never,
      'getOvertimeReport',
      'attendance',
    ],
    // 3.8: designate is lan-hub; clearing and the trust list stay on pos.
    ['designate hub', DeviceController as never, 'designateHub', 'lan-hub'],
    ['clear hub', DeviceController as never, 'clearHub', 'pos'],
    ['device keys', DeviceController as never, 'keys', 'pos'],
    // 3.11
    [
      'auto-reorder rules GET',
      PurchaseOrderController as never,
      'getAutoReorderRules',
      'inventory-automation',
    ],
    [
      'auto-reorder rules POST',
      PurchaseOrderController as never,
      'createAutoReorderRule',
      'inventory-automation',
    ],
    [
      'forecast',
      PredictionController as never,
      'getForecast',
      'inventory-automation',
    ],
    [
      'reorder suggestions',
      PredictionController as never,
      'getReorderSuggestions',
      'inventory-automation',
    ],
  ])('%s', (_name, ctrl, method, slug) => {
    expect(typeof ctrl.prototype[method]).toBe('function');
    expect(feature(ctrl, method)).toBe(slug);
    if (slug) expect(getFeatureBySlug(slug)).toBeDefined();
  });

  it('every staff review route but delivery feedback needs `reviews`', () => {
    const methods = Object.getOwnPropertyNames(
      ReviewController.prototype,
    ).filter((m) => m !== 'constructor');
    const staff = [
      'adminList',
      'visitFeedback',
      'summary',
      'reply',
      'removeReply',
      'hideVisit',
      'unhideVisit',
      'hideDish',
      'unhideDish',
    ];
    for (const m of staff) {
      expect(methods).toContain(m);
      expect(feature(ReviewController as never, m)).toBe('reviews');
    }
  });

  it('clock-out keeps working after a lapse while grace is open; clock-in does not', () => {
    expect(graceWrites(TeamController as never, 'clockOut')).toBe(
      'after-lapse',
    );
    expect(graceWrites(TeamController as never, 'clockIn')).toBe(true);
  });
});

describe('pricing v3 §3.10: accounting provider exports', () => {
  const growth = {
    tier: 'GROWTH' as const,
    enabledFeatures: [],
    grants: [],
    featureGraceExpiresAt: null,
  };
  it('generic CSV on every plan; Tally / Zoho / QuickBooks / Xero need accounting-integrations', () => {
    expect(() =>
      assertAccountingProviderAllowed(growth, 'generic'),
    ).not.toThrow();
    for (const provider of ['tally', 'zoho', 'quickbooks', 'xero']) {
      try {
        assertAccountingProviderAllowed(growth, provider);
        throw new Error('should have refused');
      } catch (e) {
        expect(
          (e as { getResponse: () => unknown }).getResponse(),
        ).toMatchObject({
          code: 'FEATURE_NOT_IN_PLAN',
          feature: 'accounting-integrations',
          requiredTier: 'PRO',
          details: { provider },
        });
      }
      expect(() =>
        assertAccountingProviderAllowed({ ...growth, tier: 'PRO' }, provider),
      ).not.toThrow();
      expect(() =>
        assertAccountingProviderAllowed(
          { ...growth, grants: ['accounting-integrations'] },
          provider,
        ),
      ).not.toThrow();
    }
  });
});
