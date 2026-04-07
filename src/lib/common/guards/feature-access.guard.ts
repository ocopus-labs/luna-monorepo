import {
  Injectable,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { BUSINESS_FEATURE_KEY } from '../decorators/require-business-feature.decorator';

@Injectable()
export class FeatureAccessGuard implements CanActivate {
  constructor(private reflector: Reflector) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const requiredFeature = this.reflector.getAllAndOverride<string>(
      BUSINESS_FEATURE_KEY,
      [context.getHandler(), context.getClass()],
    );

    if (!requiredFeature) {
      return true;
    }

    const request = context.switchToHttp().getRequest();
    const businessUser = request.businessUser;

    // If no business context (non-business route), skip
    if (!businessUser?.restaurant) {
      return true;
    }

    const enabledFeatures: string[] =
      businessUser.restaurant.enabledFeatures || [];

    if (!enabledFeatures.includes(requiredFeature)) {
      throw new ForbiddenException({
        code: 'FEATURE_DISABLED',
        feature: requiredFeature,
        message: `Feature "${requiredFeature}" is not enabled for this business. Enable it in Settings > Features.`,
      });
    }

    return true;
  }
}
