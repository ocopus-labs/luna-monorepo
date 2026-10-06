import {
  Controller,
  Post,
  Get,
  Body,
  Param,
  HttpCode,
  HttpStatus,
  Logger,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { Session, AllowAnonymous } from '@thallesp/nestjs-better-auth';
import { SubscriptionService } from './subscription.service';
import { PlanService } from './plan.service';
import { ApiCreatedResponse, ApiOkResponse } from '@nestjs/swagger';
import {
  CreateCheckoutDto,
  ChangePlanDto,
  BillingPortalResponseDto,
  BusinessOwnerSubscriptionResponseDto,
  ChangePlanResponseDto,
  CheckoutResponseDto,
  MySubscriptionResponseDto,
  SubscriptionActionResponseDto,
  SubscriptionPlansResponseDto,
  UsageResponseDto,
} from './dto';
import {
  toPlanDto,
  toSubscriptionDto,
  toUsageDto,
} from './subscription.mapper';
import {
  AllowInactiveBusiness,
  HttpCacheTTL,
  UserSession,
} from 'src/lib/common';

@Controller('subscription')
@UsePipes(new ValidationPipe({ transform: true }))
export class SubscriptionController {
  private readonly logger = new Logger(SubscriptionController.name);

  constructor(
    private subscriptionService: SubscriptionService,
    private planService: PlanService,
  ) {}

  /**
   * Public, active plans in display order (plan cards, BIL-FR-17).
   */
  @Get('plans')
  @AllowAnonymous()
  @HttpCacheTTL(300) // Cache plans for 5 minutes
  @ApiOkResponse({ type: SubscriptionPlansResponseDto })
  async getPlans(): Promise<SubscriptionPlansResponseDto> {
    const plans = (await this.planService.getAllPublicPlans()) as Parameters<
      typeof toPlanDto
    >[0][];
    return { plans: plans.map(toPlanDto) };
  }

  /**
   * The caller's own subscription (FREE is created on first read).
   */
  @Get('me')
  @ApiOkResponse({ type: MySubscriptionResponseDto })
  async getMySubscription(
    @Session() session: UserSession,
  ): Promise<MySubscriptionResponseDto> {
    const subscription = await this.subscriptionService.ensureSubscription(
      session.user.id,
    );

    this.logger.debug(
      `User ${session.user.id} subscription: plan=${subscription.plan.slug}, status=${subscription.status}`,
    );

    return {
      subscription: {
        ...toSubscriptionDto(subscription),
        hasBillingAccount: !!subscription.dodoCustomerId,
      },
    };
  }

  /**
   * Get subscription for a business (returns the owner's subscription)
   * Any team member can check what features the business has access to
   */
  @Get('business/:businessId')
  @AllowInactiveBusiness()
  @HttpCacheTTL(60)
  @ApiOkResponse({ type: BusinessOwnerSubscriptionResponseDto })
  async getBusinessSubscription(
    @Param('businessId') businessId: string,
  ): Promise<BusinessOwnerSubscriptionResponseDto> {
    const subscription =
      await this.subscriptionService.getBusinessSubscription(businessId);

    return {
      subscription: subscription ? toSubscriptionDto(subscription) : null,
    };
  }

  /**
   * Create checkout session for upgrading. `returnUrl` must be on a frontend
   * origin (BE-39).
   */
  @Post('checkout')
  @ApiCreatedResponse({ type: CheckoutResponseDto })
  async createCheckout(
    @Body() dto: CreateCheckoutDto,
    @Session() session: UserSession,
  ): Promise<CheckoutResponseDto> {
    const checkout = await this.subscriptionService.createCheckoutSession(
      session.user as any,
      dto.planSlug,
      dto.returnUrl,
    );

    return {
      checkoutUrl: checkout.checkoutUrl,
    };
  }

  /**
   * Change subscription plan
   */
  @Post('change-plan')
  @ApiCreatedResponse({ type: ChangePlanResponseDto })
  async changePlan(
    @Body() dto: ChangePlanDto,
    @Session() session: UserSession,
  ): Promise<ChangePlanResponseDto> {
    const result = await this.subscriptionService.changePlan(
      session.user as any,
      dto.planSlug,
    );

    if (result.changed) {
      return { message: 'Plan changed successfully' };
    }

    return {
      checkoutUrl: result.checkoutUrl,
      message: 'Please complete checkout to change your plan',
    };
  }

  /**
   * Cancel at the end of the billing period (IDT-06).
   */
  @Post('cancel')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: SubscriptionActionResponseDto })
  async cancel(
    @Session() session: UserSession,
  ): Promise<SubscriptionActionResponseDto> {
    const result = await this.subscriptionService.cancelSubscription(
      session.user.id,
    );

    return {
      message: result.cancelAtPeriodEnd
        ? 'Subscription will be cancelled at the end of the billing period'
        : 'Subscription cancelled immediately',
      ...result,
    };
  }

  /**
   * Undo a cancellation scheduled for the end of the period (IDT-06).
   */
  @Post('resume')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: SubscriptionActionResponseDto })
  async resume(
    @Session() session: UserSession,
  ): Promise<SubscriptionActionResponseDto> {
    const result = await this.subscriptionService.resumeSubscription(
      session.user.id,
    );
    return { message: 'Subscription will renew as usual', ...result };
  }

  /**
   * Usage against the plan for the calendar month. Limits: `null` =
   * unlimited, `0` = not included.
   */
  @Get('usage')
  @ApiOkResponse({ type: UsageResponseDto })
  async getUsage(@Session() session: UserSession): Promise<UsageResponseDto> {
    const usage = await this.subscriptionService.getCurrentUsage(
      session.user.id,
    );
    return { usage: toUsageDto(usage) };
  }

  /**
   * Get customer portal URL for managing billing
   */
  @Post('portal')
  @ApiCreatedResponse({ type: BillingPortalResponseDto })
  async getPortalUrl(
    @Session() session: UserSession,
  ): Promise<BillingPortalResponseDto> {
    const url = await this.subscriptionService.getCustomerPortalUrl(
      session.user.id,
    );

    return { url };
  }
}
