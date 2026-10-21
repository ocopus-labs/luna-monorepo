import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  PRODUCT_FLAGS,
  defaultProductFlags,
  productFlagsFrom,
  type ProductFlagValues,
} from '@ocopus/domain';
import { TtlMemo } from 'src/lib/cache/ttl-memo';
import {
  PRODUCT_ANALYTICS_OPTIONS,
  ProductAnalyticsService,
  type ProductAnalyticsOptions,
} from './product-analytics.service';

/** How long one (user, business) evaluation is reused. */
export const PRODUCT_FLAGS_MEMO_MS = 60_000;

const FLAG_KEYS = Object.keys(PRODUCT_FLAGS);

export interface ProductFlagsSubject {
  readonly userId: string;
  readonly businessId: string;
  /** `business.type` (`restaurant`, `cafe`, …). */
  readonly businessType: string;
  /** The resolved plan tier, lowercase (`free`, `pro`, …). */
  readonly planTier: string;
  /** The caller's role in this business. */
  readonly role: string;
}

/**
 * Server-evaluated product flags (PostHog plan §1.6), delivered on the
 * business context. Local evaluation only, from definitions the PostHog
 * client polls in the background: a request never makes a network call for
 * a flag. Until definitions load (or with analytics off, no flags key, or
 * an evaluation failure) every flag is its `PRODUCT_FLAGS` default. Only
 * catalog keys come back, each of the right kind (`productFlagsFrom`).
 *
 * Nothing is sent: local evaluation reads definitions, so no consent is
 * involved. A flag is a rollout switch, never a permission or an
 * entitlement (capabilities and `@RequireBusinessFeature` stay the gates).
 */
@Injectable()
export class ProductFlagsService {
  private readonly memo: TtlMemo<ProductFlagValues>;
  private readonly clock: () => number;

  constructor(
    private readonly analytics: ProductAnalyticsService,
    @Optional()
    @Inject(PRODUCT_ANALYTICS_OPTIONS)
    options: ProductAnalyticsOptions | null = null,
  ) {
    this.clock = options?.now ?? Date.now;
    this.memo = new TtlMemo<ProductFlagValues>(5_000, this.clock);
  }

  /** The caller's flags here; never rejects. */
  async forUser(subject: ProductFlagsSubject): Promise<ProductFlagValues> {
    if (!this.analytics.flagsConfigured) return defaultProductFlags();
    const key = `${subject.businessId}:${subject.userId}`;
    try {
      return await this.memo.remember(
        key,
        () => this.evaluate(subject),
        () => this.clock() + PRODUCT_FLAGS_MEMO_MS,
      );
    } catch {
      return defaultProductFlags();
    }
  }

  private async evaluate(
    subject: ProductFlagsSubject,
  ): Promise<ProductFlagValues> {
    const pending = this.analytics.localFlags(subject.userId, {
      groups: { business: subject.businessId },
      groupProperties: {
        business: {
          business_type: subject.businessType,
          plan_tier: subject.planTier,
        },
      },
      personProperties: { role: subject.role },
      flagKeys: FLAG_KEYS,
    });
    // Not loaded yet: the defaults, and nothing kept, so the first request
    // after the definitions arrive sees them.
    if (pending === null) throw new DefinitionsNotLoaded();
    return productFlagsFrom(await pending);
  }
}

class DefinitionsNotLoaded extends Error {}
