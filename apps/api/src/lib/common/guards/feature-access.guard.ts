import {
  Injectable,
  CanActivate,
  ConflictException,
  ExecutionContext,
  ForbiddenException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  featureGrantedFor,
  featureSwitchedOn,
  getFeatureBySlug,
  isStoreOnlyRoute,
  minimumTierFor,
  isWarehouse,
  type FeatureTier,
} from '@ocopus/domain';
import { BUSINESS_FEATURE_KEY } from '../decorators/require-business-feature.decorator';
import {
  ALLOW_GRACE_WRITES_KEY,
  type AllowGraceWritesMode,
} from '../decorators/allow-grace-writes.decorator';
import type { BusinessAccessState } from '../utils/access-cache.util';

/**
 * `@RequireBusinessFeature('<slug>')`: **a plan grants, a toggle enables**
 * (platform-admin brief §3.4, D7). This is the one plan-feature mechanism;
 * `SubscriptionGuard`/`@RequireFeature` are retired into it.
 *
 * 1. Toggle: the slug must be in the business's `enabledFeatures`
 *    (`FEATURE_DISABLED`).
 * 2. Plan: the business's tier (`resolveEntitlement`, cached in
 *    `biz-features` by BusinessAccessGuard) must grant the feature
 *    (`featureGranted`: its `minimumTier`, or one of the first two Free
 *    picks on FREE). A plan-only feature (`full-analytics`) skips step 1. A feature that is on but no longer granted (downgrade,
 *    trial or comp end, on hold) is read-only while the business's grace
 *    window is open (`FEATURE_GRACE_READONLY`), then `FEATURE_NOT_IN_PLAN`
 *    with `{feature, requiredTier}`; the expiry job switches it off.
 * 3. Grace: during a grace window extras are read-only regardless.
 *
 * RX-08: a warehouse (`businessKind`) sells nothing. Its gated selling routes
 * are closed by its feature set (a warehouse is never offered `pos`,
 * `tables`, `qr-ordering`, …); the ungated ones (`isStoreOnlyRoute`: orders,
 * payments, cash drawer, returns, customers, ordering settings) refuse writes
 * here with `WAREHOUSE_NO_SALES`. Reads still answer (empty), so a shared
 * screen polling a count never errors.
 */
@Injectable()
export class FeatureAccessGuard implements CanActivate {
  constructor(private reflector: Reflector) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    this.refuseWarehouseSale(context);

    const required = this.reflector.getAllAndOverride<
      string | string[] | undefined
    >(BUSINESS_FEATURE_KEY, [context.getHandler(), context.getClass()]);
    // Any-of: one enabled slug opens the route.
    const requiredFeatures = (
      Array.isArray(required) ? required : [required]
    ).filter((f): f is string => !!f);

    if (requiredFeatures.length === 0) {
      return true;
    }

    const request = context.switchToHttp().getRequest();
    const businessUser = request.businessUser;

    // If no business context (non-business route), skip
    if (!businessUser?.business) {
      return true;
    }

    const restaurant = businessUser.business as BusinessAccessState;
    const enabledFeatures: string[] = restaurant.enabledFeatures || [];
    const tier: FeatureTier = restaurant.tier ?? 'FREE';
    // Pricing v3 §2.2: per-business grants (grandfather / comp / add-on).
    const grants: string[] = restaurant.grants ?? [];
    // Pricing v4: per-type tiers (`simple-stock` is FREE for retail). An
    // entry without the type (an older cache entry) uses the feature's own
    // tier, which is never lower: fail closed.
    const granted = (slug: string) =>
      featureGrantedFor(tier, slug, {
        enabledFeatures,
        grants,
        businessType: restaurant.type,
      });
    // No toggle: the plan alone switches a plan-only feature on. A
    // `coveredBy` alias counts as the toggle (`inventory` → `purchasing`).
    const enabled = (slug: string) =>
      !!getFeatureBySlug(slug)?.planOnly ||
      featureSwitchedOn(slug, enabledFeatures);

    const requiredFeature =
      requiredFeatures.find((f) => enabled(f) && granted(f)) ??
      requiredFeatures.find((f) => enabled(f)) ??
      requiredFeatures[0];

    if (!enabled(requiredFeature)) {
      throw new ForbiddenException({
        code: 'FEATURE_DISABLED',
        feature: requiredFeature,
        ...(requiredFeatures.length > 1 && { anyOf: requiredFeatures }),
        message: `Feature "${requiredFeature}" is not enabled for this business. Enable it in Settings > Features.`,
      });
    }

    const graceExpiresAt = restaurant.featureGraceExpiresAt;
    const inGrace = !!graceExpiresAt && new Date(graceExpiresAt) > new Date();
    const method = request.method?.toUpperCase();
    const isWrite = !!method && method !== 'GET';
    const graceWrites = this.reflector.getAllAndOverride<
      AllowGraceWritesMode | undefined
    >(ALLOW_GRACE_WRITES_KEY, [context.getHandler(), context.getClass()]);

    if (!granted(requiredFeature)) {
      const requiredTier = minimumTierFor(requiredFeature, restaurant.type);
      // Pricing v3 §3.7: a write marked `afterLapse` (clock-out) finishes
      // while the grace window is open, even for a plan-only feature.
      if (inGrace && graceWrites === 'after-lapse') return true;
      // A plan-only feature has no toggle to keep read-only: grace never
      // opens it below its tier (it would hand a Free business full
      // analytics for the whole window).
      if (inGrace && !getFeatureBySlug(requiredFeature)?.planOnly) {
        if (!isWrite) return true;
        throw new ForbiddenException({
          code: 'FEATURE_GRACE_READONLY',
          feature: requiredFeature,
          requiredTier,
          details: { feature: requiredFeature, requiredTier },
          message: `"${requiredFeature}" is read-only until the grace period ends. Choose a plan to keep using it.`,
        });
      }
      throw new ForbiddenException({
        code: 'FEATURE_NOT_IN_PLAN',
        feature: requiredFeature,
        requiredTier,
        details: { feature: requiredFeature, requiredTier },
        message: `"${requiredFeature}" isn't on this business's plan. The owner can upgrade to turn it on.`,
      });
    }

    // Grace period: extras are read-only (GET allowed, writes blocked)
    if (inGrace && isWrite) {
      if (!graceWrites) {
        throw new ForbiddenException({
          code: 'FEATURE_GRACE_READONLY',
          feature: requiredFeature,
          message: `Feature "${requiredFeature}" is in read-only mode during the grace period. Upgrade your plan to restore full access.`,
        });
      }
    }

    return true;
  }

  /** RX-08: no order, payment, drawer, return or customer writes at a warehouse. */
  private refuseWarehouseSale(context: ExecutionContext): void {
    // Sockets never carry a business route; hand-built contexts may lack getType.
    if ((context.getType?.() ?? 'http') !== 'http') return;
    const request = context.switchToHttp().getRequest();
    const state = request.businessUser?.business as
      BusinessAccessState | undefined;
    if (!state || !isWarehouse(state.businessKind)) return;
    const method = request.method?.toUpperCase();
    if (!method || method === 'GET' || method === 'HEAD') return;
    const path: unknown = request.route?.path;
    if (typeof path !== 'string' || !isStoreOnlyRoute(path)) return;
    throw new ConflictException({
      code: 'WAREHOUSE_NO_SALES',
      message:
        "This business is a warehouse, so it doesn't sell. Sell from a store; move stock with a transfer.",
    });
  }
}
