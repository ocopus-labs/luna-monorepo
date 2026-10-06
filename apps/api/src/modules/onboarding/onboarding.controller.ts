import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { Session } from '@thallesp/nestjs-better-auth';
import { OnboardingService } from './onboarding.service';
import { ApiOkResponse } from '@nestjs/swagger';
import {
  IncompleteOnboardingListDto,
  OnboardingStatusDto,
  UpdateOnboardingStateDto,
} from './dto';
import { BusinessRoles, UserSession } from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';

/**
 * Business-scoped wizard progress.
 *
 * Guarded by the standard three (AuthGuard -> RolesGuard -> BusinessAccessGuard),
 * so membership of this business is verified before either handler runs.
 */
@Controller('business/:businessId/onboarding')
@UsePipes(new ValidationPipe({ transform: true }))
export class OnboardingController {
  constructor(private readonly onboardingService: OnboardingService) {}

  @Get()
  @ApiOkResponse({ type: OnboardingStatusDto })
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  async getStatus(@Param('businessId') businessId: string) {
    return this.onboardingService.getStatus(businessId);
  }

  @Patch()
  @ApiOkResponse({ type: OnboardingStatusDto })
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  async updateState(
    @Param('businessId') businessId: string,
    @Body() dto: UpdateOnboardingStateDto,
    @Session() session: UserSession,
  ) {
    return this.onboardingService.updateState(businessId, dto, session.user.id);
  }
}

/**
 * User-scoped, deliberately separate from the controller above: "which of my
 * businesses are unfinished" has no single businessId, so it cannot sit behind
 * BusinessAccessGuard. Scoped by the session's own user id -- never a param --
 * so it cannot be used to enumerate another owner's businesses.
 */
@Controller('onboarding')
@UsePipes(new ValidationPipe({ transform: true }))
export class OnboardingSummaryController {
  constructor(private readonly onboardingService: OnboardingService) {}

  @Get('incomplete')
  @ApiOkResponse({ type: IncompleteOnboardingListDto })
  async listIncomplete(@Session() session: UserSession) {
    const businesses = await this.onboardingService.listIncompleteForOwner(
      session.user.id,
    );
    return { businesses };
  }
}
