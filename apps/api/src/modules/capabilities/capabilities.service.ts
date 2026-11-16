import { createHash } from 'node:crypto';
import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import type { Cache } from 'cache-manager';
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
import { PrismaService } from 'src/modules/prisma';
import { TtlMemo } from 'src/lib/cache/ttl-memo';
import type { RequestBusinessUser } from 'src/lib/common/types/business-user.type';
import {
  loadBusinessAccessState,
  loadCachedMembership,
  type BusinessAccessState,
} from 'src/lib/common/utils/access-cache.util';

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
/** How long an evaluated capability set is reused per context (perf PR 2). */
const EVALUATION_TTL_MS = 10 * 60_000;

@Injectable()
export class CapabilitiesService {
  private manifestHash: string | null = null;
  /**
   * Evaluated sets by context hash (perf PR 2): the answer is a pure
   * function of the rules (fixed per build) and the context (role, type,
   * status, features, tier, grace), so every member of every business with
   * the same context shares one evaluation. Nothing tenant-specific is in a
   * value: only the capability ids allowed and denied.
   */
  private readonly evaluations = new TtlMemo<
    ReturnType<typeof evaluateUiCapabilities>
  >(2_000);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(CACHE_MANAGER) private readonly cache: Cache,
  ) {}

  /**
   * The set for a signed-in user in a business, outside the business-scoped
   * guard stack (perf PR 5, plan §2.1.5): `GET business/slug/:slug/context`
   * returns it with the context so the tenant layout skips one serial round
   * trip. The membership and access state come from the same cached loaders
   * `BusinessAccessGuard` uses, so the answer is exactly what
   * `GET business/:businessId/capabilities` would give. Null when the user
   * has no membership there (the caller then answers as it always did).
   */
  async forUser(
    userId: string,
    businessId: string,
  ): Promise<UiCapabilitySet | null> {
    const membership = await loadCachedMembership(
      this.cache,
      this.prisma,
      userId,
      businessId,
    );
    if (!membership) return null;
    const restaurant = await loadBusinessAccessState(
      this.cache,
      this.prisma,
      businessId,
    );
    return this.forMember(businessId, {
      ...(membership as RequestBusinessUser),
      business: restaurant,
    });
  }

  /**
   * The business type: from the access state the guard attached (perf PR 2),
   * else one read scoped by the tenant id the guard just authorised.
   */
  private async businessType(
    businessId: string,
    state: Partial<BusinessAccessState>,
  ): Promise<string> {
    if (typeof state.type === 'string' && state.type) return state.type;
    const business = await this.prisma.business.findUnique({
      where: { id: businessId },
      select: { type: true },
    });
    if (!business) {
      throw new NotFoundException({
        code: 'BUSINESS_NOT_FOUND',
        message: 'Business not found',
      });
    }
    return business.type;
  }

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
    const state = (member.business ?? {}) as Partial<BusinessAccessState>;
    const businessType = await this.businessType(businessId, state);
    const tier: FeatureTier = state.tier ?? 'FREE';
    const enabledFeatures = [...(state.enabledFeatures ?? [])];
    const grants = [...(state.grants ?? [])].sort();
    const graceUntil = state.featureGraceExpiresAt
      ? new Date(state.featureGraceExpiresAt).getTime()
      : NaN;
    const grace = Number.isFinite(graceUntil) && graceUntil > now.getTime();

    // Exactly the context the web built from the business context
    // (`capabilityContext`): no effective permissions yet (BE-35 is not
    // wired into can()), so the set matches what the web showed.
    // RX-08: a warehouse's features and selling routes are closed.
    const businessKind = state.businessKind ?? 'store';
    const ctx: CapabilityContext = {
      role: member.role,
      businessType,
      businessKind,
      businessStatus: state.status ?? 'deleted',
      enabledFeatures,
      planFeatures: planFeaturesForTier(
        tier,
        enabledFeatures,
        grants,
        businessType,
      ),
      graceActive: grace,
    };
    const contextHash = hash({
      role: ctx.role,
      type: ctx.businessType,
      // Only a warehouse adds the key, so every store's version is unchanged.
      ...(businessKind !== 'store' && { kind: businessKind }),
      status: ctx.businessStatus,
      features: [...enabledFeatures].sort(),
      tier,
      grants,
      grace,
    });
    // Same key, same answer: the hash covers every input of the evaluation
    // (planFeatures derives from tier + features + grants).
    let evaluated = this.evaluations.get(contextHash);
    if (!evaluated) {
      evaluated = evaluateUiCapabilities(ctx, { tier, grants });
      this.evaluations.set(
        contextHash,
        evaluated,
        Date.now() + EVALUATION_TTL_MS,
      );
    }
    const { allowed, denied } = evaluated;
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
    const state = (member.business ?? {}) as Partial<BusinessAccessState>;
    return setupCapabilities({
      role: member.role,
      businessType: await this.businessType(businessId, state),
      businessKind: state.businessKind ?? 'store',
      businessStatus: state.status ?? 'deleted',
      enabledFeatures: [...(state.enabledFeatures ?? [])],
    });
  }
}
