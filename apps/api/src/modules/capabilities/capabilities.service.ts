import { createHash } from 'node:crypto';
import { Injectable, NotFoundException } from '@nestjs/common';
import {
  CAPABILITY_MANIFEST,
  evaluateUiCapabilities,
  planFeaturesForTier,
  setupCapabilities,
  uiCapabilityDefinitions,
  type CapabilityContext,
  type FeatureTier,
  type SetupCapabilities,
  type UiCapabilitySet,
} from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import type { RequestBusinessUser } from 'src/lib/common/types/business-user.type';
import type { BusinessAccessState } from 'src/lib/common/utils/access-cache.util';

const hash = (value: unknown) =>
  createHash('sha256')
    .update(JSON.stringify(value))
    .digest('base64url')
    .slice(0, 16);

/**
 * The evaluated UI capability set (BE-TAURI-01, tauri-offline-brief §3.2).
 *
 * The context is the one the guards just enforced for this request: the
 * caller's membership role and the business's feature, status and tier state
 * that `BusinessAccessGuard` attached (`biz-features`), so the answers match
 * what `RolesGuard`/`BusinessAccessGuard`/`FeatureAccessGuard` will do on the
 * routes behind them. Evaluation is `can()` over the generated manifest, the
 * same function the web ran in its server loads before this endpoint.
 */
@Injectable()
export class CapabilitiesService {
  private manifestHash: string | null = null;

  constructor(private readonly prisma: PrismaService) {}

  /** Changes when the API's guard metadata or the UI capability map changes. */
  private rulesVersion(): string {
    this.manifestHash ??= hash([
      CAPABILITY_MANIFEST.routes,
      uiCapabilityDefinitions(),
    ]);
    return this.manifestHash;
  }

  async forMember(
    businessId: string,
    member: RequestBusinessUser,
    now: Date = new Date(),
  ): Promise<UiCapabilitySet> {
    // The business type is the one input the guard state lacks. Scoped by
    // the tenant id the guard just authorised.
    const business = await this.prisma.restaurant.findUnique({
      where: { id: businessId },
      select: { type: true },
    });
    if (!business) {
      throw new NotFoundException({
        code: 'BUSINESS_NOT_FOUND',
        message: 'Business not found',
      });
    }

    const state = (member.restaurant ?? {}) as Partial<BusinessAccessState>;
    const tier: FeatureTier = state.tier ?? 'FREE';
    const enabledFeatures = [...(state.enabledFeatures ?? [])];
    const graceUntil = state.featureGraceExpiresAt
      ? new Date(state.featureGraceExpiresAt).getTime()
      : NaN;
    const grace = Number.isFinite(graceUntil) && graceUntil > now.getTime();

    // Exactly the context the web built from the business context
    // (`capabilityContext`): no effective permissions yet (BE-35 is not
    // wired into can()), so the set matches what the web showed.
    const ctx: CapabilityContext = {
      role: member.role,
      businessType: business.type,
      businessStatus: state.status ?? 'deleted',
      enabledFeatures,
      planFeatures: planFeaturesForTier(tier, enabledFeatures),
      graceActive: grace,
    };
    const { allowed, denied } = evaluateUiCapabilities(ctx, { tier });
    const contextHash = hash({
      role: ctx.role,
      type: ctx.businessType,
      status: ctx.businessStatus,
      features: [...enabledFeatures].sort(),
      tier,
      grace,
    });
    return {
      version: `${this.rulesVersion()}:${contextHash}`,
      role: member.role,
      tier,
      grace,
      allowed,
      denied,
    };
  }

  /**
   * The setup wizard's controls for a business still being set up (PRD 02
   * ONB-FR-12; TAURI-02 moved this off the web server). Exactly what the web
   * evaluated before: `setupCapabilities` over the caller's role and the
   * business's type, status and enabled features, with no plan or grace
   * input (creating a business is never plan-gated, D6). Read from the state
   * the guards just enforced for this request.
   */
  async setupForMember(
    businessId: string,
    member: RequestBusinessUser,
  ): Promise<SetupCapabilities> {
    const business = await this.prisma.restaurant.findUnique({
      where: { id: businessId },
      select: { type: true },
    });
    if (!business) {
      throw new NotFoundException({
        code: 'BUSINESS_NOT_FOUND',
        message: 'Business not found',
      });
    }
    const state = (member.restaurant ?? {}) as Partial<BusinessAccessState>;
    return setupCapabilities({
      role: member.role,
      businessType: business.type,
      businessStatus: state.status ?? 'deleted',
      enabledFeatures: [...(state.enabledFeatures ?? [])],
    });
  }
}
