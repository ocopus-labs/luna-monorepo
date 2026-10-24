import {
  BadRequestException,
  Injectable,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Inject,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Cache } from 'cache-manager';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { BUSINESS_ROLES_KEY } from '../decorators/business-roles.decorator';
import { PERMISSION_KEY } from '../decorators/require-permission.decorator';
import { NOT_BUSINESS_SCOPED_KEY } from '../decorators/not-business-scoped.decorator';
import {
  ALLOW_CLOSING_BUSINESS_KEY,
  ALLOW_INACTIVE_BUSINESS_KEY,
} from '../decorators/allow-inactive-business.decorator';
import { getEffectivePermissions } from 'src/lib/auth/roles.constants';
import { requestDevice } from 'src/lib/auth/device-auth';
import type { RequestBusinessUser } from '../types/business-user.type';
import {
  isBusinessBlocked,
  loadBusinessAccessState,
  loadCachedMembership,
  type BusinessAccessState,
} from '../utils/access-cache.util';

export type { BusinessAccessState };

@Injectable()
export class BusinessAccessGuard implements CanActivate {
  constructor(
    private reflector: Reflector,
    private prisma: PrismaService,
    @Inject(CACHE_MANAGER) private cacheManager: Cache,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const params = request.params as Record<string, unknown> | undefined;
    const businessId = params?.businessId;

    // Absent means this simply is not a business-scoped endpoint — pass through.
    if (businessId === undefined || businessId === null) {
      return true;
    }

    // A user-scoped route that carries a business id only as a value
    // (`@NotBusinessScoped`, FND-2): the handler scopes to the session user.
    if (
      this.reflector.getAllAndOverride<boolean>(NOT_BUSINESS_SCOPED_KEY, [
        context.getHandler(),
        context.getClass(),
      ])
    ) {
      return true;
    }

    /**
     * Present but blank is a different thing entirely, and it used to take the
     * same exit.
     *
     * The old test was `if (!businessId)`, which an empty string satisfies. So a
     * business-scoped route reached with an empty id was treated as unscoped:
     * the membership lookup was skipped, `request.businessUser` was never set,
     * and the handler ran anyway — breaking the contract `@CurrentBusinessUser`
     * documents ("always populated; the guard throws before the handler runs")
     * and 500ing on the first read of `membership.role`.
     *
     * A 500 was the visible symptom; the real problem is that the tenant check
     * was skipped rather than failed. Anything that leaks past here has no
     * membership behind it, so this refuses instead of passing through.
     */
    if (typeof businessId !== 'string' || businessId.trim() === '') {
      throw new BadRequestException({
        code: 'INVALID_BUSINESS_ID',
        message: 'This endpoint requires a business id.',
      });
    }

    const user = request.user;
    if (!user) {
      /**
       * No user on a business-scoped route means one of two things, and they
       * must not share an exit.
       *
       * The benign one: the route is deliberately public — a storefront menu,
       * an order-tracking page — reached by someone with no session. There is
       * no membership to resolve and nothing to check, so it passes.
       *
       * The other one is a bug in guard ordering. This guard needs the
       * `request.user` that Better Auth's `AuthGuard` attaches; if that guard
       * has not run yet, every request looks anonymous and the old blanket
       * `return true` skipped the membership lookup, the role check and the
       * feature check on all of them — failing open on the tenant boundary
       * while looking perfectly healthy. That is what this branch used to do.
       *
       * So the pass-through is now conditional on the route actually saying it
       * is public. Anything else 401s, which is both the correct answer for a
       * genuinely unauthenticated caller and a loud failure if the ordering
       * ever regresses again.
       */
      const isPublic =
        this.reflector.getAllAndOverride<boolean>('PUBLIC', [
          context.getHandler(),
          context.getClass(),
        ]) ??
        this.reflector.getAllAndOverride<boolean>('OPTIONAL', [
          context.getHandler(),
          context.getClass(),
        ]);

      if (isPublic) return true;

      throw new UnauthorizedException({
        code: 'UNAUTHENTICATED',
        message: 'This endpoint requires a signed-in user.',
      });
    }

    // A shared (paired) device reaches only the business it was paired to,
    // whoever is signed in on it (TAURI-03). Personal devices and browsers
    // carry no device, so nothing changes for them.
    const device = requestDevice(request);
    if (device?.kind === 'shared' && device.businessId !== businessId) {
      throw new ForbiddenException({
        code: 'DEVICE_BUSINESS_MISMATCH',
        message: 'This device only reaches the business it was paired to.',
      });
    }

    // 1. Check if already resolved on this request (per-request cache)
    if (request.businessUser) {
      await this.attachRestaurantFeatures(request, businessId);
      this.assertBusinessUsable(context, request);
      return this.checkRolesAndPermissions(context, request);
    }

    // 2. Cross-request cache (5 min TTL), else the DB: direct membership, else
    // franchise fallback. `loadCachedMembership` is shared with the socket
    // gateways' resolver and API-key validation so all three agree.
    //
    // The key is `biz-access:v4:{userId}:{businessId}`. It is versioned so that
    // a release which changes what a cached entry means never serves the old
    // meaning: `v2` added `id`, `v3` the franchise mapping and banned-user
    // rules. Every membership change invalidates it through
    // `utils/access-cache.util.ts` (IDT-10).
    const membership = await loadCachedMembership(
      this.cacheManager,
      this.prisma,
      user.id,
      businessId,
    );
    if (!membership) {
      throw new ForbiddenException({
        code: 'BUSINESS_ACCESS_DENIED',
        message: 'You do not have access to this business',
      });
    }
    request.businessUser = membership as RequestBusinessUser;

    await this.attachRestaurantFeatures(request, businessId);
    this.assertBusinessUsable(context, request);
    return this.checkRolesAndPermissions(context, request);
  }

  /**
   * Attach the business's dynamic-feature state to request.businessUser so the
   * global FeatureAccessGuard (which runs after this guard) can enforce
   * @RequireBusinessFeature. Without this, that guard short-circuits to "allow"
   * because businessUser.business is undefined.
   *
   * Feature state is cached under its own per-business key (not the per-user
   * role cache) so toggling a feature invalidates only this and propagates
   * within one request — see BusinessService.invalidateFeatureCache.
   */
  private async attachRestaurantFeatures(
    request: any,
    businessId: string,
  ): Promise<void> {
    if (!request.businessUser) return;

    // Feature set + status, from `biz-features` or the DB (one query either
    // way — status costs nothing extra).
    const features = await loadBusinessAccessState(
      this.cacheManager,
      this.prisma,
      businessId,
    );

    // Always overwrite so a feature toggle (which busts biz-features) is
    // reflected even when the per-user role object came from the 5-min cache.
    request.businessUser.business = features;
  }

  /**
   * Refuse a suspended or deleted business (IDT-03).
   *
   * `Restaurant.status` was written by admin suspension and by soft delete but
   * read by nothing except list filters, so both left the business fully
   * operational. The status rides in the cached features object, so this costs
   * no extra query. Routes marked `@AllowInactiveBusiness()` (viewing billing,
   * features, the team; revoking keys) stay reachable so the state can be seen
   * and resolved.
   */
  private assertBusinessUsable(
    context: ExecutionContext,
    request: { businessUser?: RequestBusinessUser },
  ): void {
    const state = request.businessUser?.business as
      BusinessAccessState | undefined;
    const status = state?.status;
    if (!isBusinessBlocked(status)) return;

    const allowed = this.reflector.getAllAndOverride<boolean>(
      ALLOW_INACTIVE_BUSINESS_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (allowed === true) return;

    // Compliance PR-3: a closing business keeps its exports and the cancel
    // route until the closing period ends.
    if (status === 'deleted' && state?.closing === true) {
      const closingOk = this.reflector.getAllAndOverride<boolean>(
        ALLOW_CLOSING_BUSINESS_KEY,
        [context.getHandler(), context.getClass()],
      );
      if (closingOk === true) return;
    }

    if (status === 'suspended') {
      throw new ForbiddenException({
        code: 'BUSINESS_SUSPENDED',
        message:
          'This business has been suspended. Contact support to restore access.',
      });
    }
    throw new ForbiddenException({
      code: 'BUSINESS_DELETED',
      message: 'This business has been deleted.',
    });
  }

  private checkRolesAndPermissions(
    context: ExecutionContext,
    request: any,
  ): boolean {
    const effectiveRole = request.businessUser.role;

    // Check business-specific role requirements
    const requiredRoles = this.reflector.getAllAndOverride<string[]>(
      BUSINESS_ROLES_KEY,
      [context.getHandler(), context.getClass()],
    );

    if (requiredRoles && requiredRoles.length > 0) {
      if (!requiredRoles.includes(effectiveRole)) {
        throw new ForbiddenException({
          code: 'ROLE_REQUIRED',
          message: 'You do not have permission to perform this action',
          details: { requiredRoles },
        });
      }
    }

    // Check permission-based requirements
    const requiredPermissions = this.reflector.getAllAndOverride<string[]>(
      PERMISSION_KEY,
      [context.getHandler(), context.getClass()],
    );

    if (requiredPermissions && requiredPermissions.length > 0) {
      // The member's *effective* permissions — role defaults minus anything
      // revoked from them (M3). Checking the role alone ignored revocations.
      const member = (request as { businessUser: RequestBusinessUser })
        .businessUser;
      const held = new Set(
        getEffectivePermissions(member.role, member.permissions),
      );
      const hasAll = requiredPermissions.every((perm) => held.has(perm));
      if (!hasAll) {
        throw new ForbiddenException({
          code: 'PERMISSION_REQUIRED',
          message: 'You do not have the required permissions for this action',
          details: {
            requiredPermissions: requiredPermissions.filter(
              (perm) => !held.has(perm),
            ),
          },
        });
      }
    }

    return true;
  }
}
