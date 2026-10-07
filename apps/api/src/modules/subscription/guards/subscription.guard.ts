import {
  Injectable,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Logger,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { SubscriptionService } from '../subscription.service';
import { FEATURE_KEY } from '../decorators/require-feature.decorator';

/**
 * Plan-feature gate for `@RequireFeature('<feature>')` (BE-15).
 *
 * The plan is the **business owner's** (`checkBusinessFeatureAccess`, the same
 * subscription the business context reports to the web), never the caller's:
 * a manager or cashier has no subscription of their own, so checking theirs
 * locked every non-owner out of a Pro business. Routes without a
 * `:businessId` (account-level) fall back to the caller's own plan.
 *
 * `@RequireFeature` may sit on the handler or the controller class (the
 * handler wins); before, a class-level decorator was silently ignored.
 * A missing feature is 403 `PLAN_FEATURE_REQUIRED` with `details.feature`.
 */
@Injectable()
export class SubscriptionGuard implements CanActivate {
  private readonly logger = new Logger(SubscriptionGuard.name);

  constructor(
    private subscriptionService: SubscriptionService,
    private reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const requiredFeature = this.reflector.getAllAndOverride<
      string | undefined
    >(FEATURE_KEY, [context.getHandler(), context.getClass()]);

    // No feature requirement - allow access
    if (!requiredFeature) {
      return true;
    }

    const request = context.switchToHttp().getRequest<{
      session?: { user?: { id?: string } };
      params?: Record<string, string | undefined>;
    }>();
    const userId = request.session?.user?.id;

    if (!userId) {
      this.logger.warn('No user ID found in session');
      throw new ForbiddenException('Authentication required');
    }

    const businessId = request.params?.businessId;
    const hasAccess =
      typeof businessId === 'string' && businessId
        ? await this.subscriptionService.checkBusinessFeatureAccess(
            businessId,
            requiredFeature,
          )
        : await this.subscriptionService.checkFeatureAccess(
            userId,
            requiredFeature,
          );

    if (!hasAccess) {
      this.logger.debug(
        `Plan feature ${requiredFeature} not on the plan (business=${typeof businessId === 'string' ? businessId : '-'}, user=${userId})`,
      );
      throw new ForbiddenException({
        code: 'PLAN_FEATURE_REQUIRED',
        message: `${this.getFeatureDisplayName(requiredFeature)} isn't on this business's plan. The owner can upgrade to turn it on.`,
        details: { feature: requiredFeature },
      });
    }

    return true;
  }

  /**
   * Get human-readable feature name
   */
  private getFeatureDisplayName(feature: string): string {
    const names: Record<string, string> = {
      kitchenDisplay: 'The kitchen display',
      analytics_advanced: 'Advanced analytics',
      inventory: 'Inventory management',
      expenses: 'Expense management',
      api: 'API access',
      whiteLabel: 'White label',
    };

    return names[feature] || feature;
  }
}
