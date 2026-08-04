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
import { hasPermission, type UserRole } from 'src/lib/auth/roles.constants';
import type { RequestBusinessUser } from '../types/business-user.type';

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

    // 1. Check if already resolved on this request (per-request cache)
    if (request.businessUser) {
      await this.attachRestaurantFeatures(request, businessId);
      return this.checkRolesAndPermissions(context, request);
    }

    // 2. Check cross-request cache (5 min TTL)
    //
    // `v2` because the cached object gained `id`. Without the bump, entries
    // written before this change would keep being served for up to five minutes
    // after a deploy — with `id` undefined, which is exactly the state the
    // handlers below are being fixed not to see.
    const cacheKey = `biz-access:v2:${user.id}:${businessId}`;
    const cached = await this.cacheManager.get<RequestBusinessUser>(cacheKey);

    if (cached) {
      request.businessUser = cached;
      await this.attachRestaurantFeatures(request, businessId);
      return this.checkRolesAndPermissions(context, request);
    }

    // 3. DB lookup
    const businessUser = await this.prisma.businessUser.findFirst({
      where: {
        userId: user.id,
        restaurantId: businessId,
        status: 'active',
      },
      // `id` is the membership's own id -- the value `Shift.businessUserId`,
      // `LeaveRequest.businessUserId` and `Appointment.staffId` all reference.
      // Leaving it out meant every handler reading `req.businessUser.id` got
      // `undefined`: filing a leave request always 400'd, and the STAFF branch
      // of the leave-request list silently dropped its own-rows-only filter.
      select: { id: true, role: true, permissions: true },
    });

    if (!businessUser) {
      // Fallback: check franchise membership
      const business = await this.prisma.restaurant.findUnique({
        where: { id: businessId },
        select: { franchiseId: true },
      });

      if (business?.franchiseId) {
        const franchiseUser = await this.prisma.franchiseUser.findFirst({
          where: {
            userId: user.id,
            franchiseId: business.franchiseId,
            status: 'active',
          },
        });

        if (franchiseUser) {
          const mappedRole =
            franchiseUser.role === 'franchise_owner'
              ? 'franchise_owner'
              : franchiseUser.role;

          request.businessUser = {
            role: mappedRole,
            permissions: franchiseUser.permissions,
            franchiseAccess: true,
          };
        } else {
          throw new ForbiddenException(
            'You do not have access to this business',
          );
        }
      } else {
        throw new ForbiddenException('You do not have access to this business');
      }
    } else {
      request.businessUser = {
        id: businessUser.id,
        role: businessUser.role,
        permissions: businessUser.permissions,
      };
    }

    // 4. Cache result for 5 minutes
    await this.cacheManager.set(cacheKey, request.businessUser, 300_000);

    await this.attachRestaurantFeatures(request, businessId);
    return this.checkRolesAndPermissions(context, request);
  }

  /**
   * Attach the business's dynamic-feature state to request.businessUser so the
   * global FeatureAccessGuard (which runs after this guard) can enforce
   * @RequireBusinessFeature. Without this, that guard short-circuits to "allow"
   * because businessUser.restaurant is undefined.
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

    const cacheKey = `biz-features:${businessId}`;
    let features = await this.cacheManager.get<{
      enabledFeatures: string[];
      featureGraceExpiresAt: Date | string | null;
    }>(cacheKey);

    if (!features) {
      const restaurant = await this.prisma.restaurant.findUnique({
        where: { id: businessId },
        select: { enabledFeatures: true, featureGraceExpiresAt: true },
      });
      features = {
        enabledFeatures: restaurant?.enabledFeatures ?? [],
        featureGraceExpiresAt: restaurant?.featureGraceExpiresAt ?? null,
      };
      await this.cacheManager.set(cacheKey, features, 300_000);
    }

    // Always overwrite so a feature toggle (which busts biz-features) is
    // reflected even when the per-user role object came from the 5-min cache.
    request.businessUser.restaurant = features;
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
        throw new ForbiddenException(
          'You do not have permission to perform this action',
        );
      }
    }

    // Check permission-based requirements
    const requiredPermissions = this.reflector.getAllAndOverride<string[]>(
      PERMISSION_KEY,
      [context.getHandler(), context.getClass()],
    );

    if (requiredPermissions && requiredPermissions.length > 0) {
      const role = effectiveRole as UserRole;
      const hasAll = requiredPermissions.every((perm) =>
        hasPermission(role, perm),
      );
      if (!hasAll) {
        throw new ForbiddenException(
          'You do not have the required permissions for this action',
        );
      }
    }

    return true;
  }
}
