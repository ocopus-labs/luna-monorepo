import {
  Body,
  Controller,
  GoneException,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { Session, AllowAnonymous } from '@thallesp/nestjs-better-auth';
import { ApiGoneResponse, ApiOkResponse } from '@nestjs/swagger';
import { PlanService } from './plan.service';
import { BusinessBillingService } from './business-billing.service';
import {
  AccountBillingResponseDto,
  MovePlanDto,
  MovePlanResponseDto,
  SubscriptionPlansResponseDto,
} from './dto';
import { toPlanDto, toPlansTrialDto } from './subscription.mapper';
import { HttpCacheTTL, UserSession } from 'src/lib/common';
import { billingConfig } from 'src/lib/billing';

function retired(replacement: string): never {
  throw new GoneException({
    code: 'ENDPOINT_RETIRED',
    message:
      'Plans are per business now. Use the business billing routes instead.',
    details: { replacement },
  });
}

/**
 * Account-level billing (platform-admin brief §3.9, §12.1). The plan belongs
 * to the business: this controller keeps the public plan list, the owner's
 * per-business list (pa21) and the one-time plan move. The account-scoped
 * routes answer **410 `ENDPOINT_RETIRED`** with the replacement: they can't
 * be answered correctly once a business, not an account, is billed.
 */
@Controller('subscription')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
export class SubscriptionController {
  constructor(
    private planService: PlanService,
    private billing: BusinessBillingService,
  ) {}

  /** Public, active plans in display order (plan cards, BIL-FR-17). */
  @Get('plans')
  @AllowAnonymous()
  @HttpCacheTTL(300)
  @ApiOkResponse({ type: SubscriptionPlansResponseDto })
  async getPlans(): Promise<SubscriptionPlansResponseDto> {
    const plans = (await this.planService.getAllPublicPlans()) as Parameters<
      typeof toPlanDto
    >[0][];
    const cfg = billingConfig();
    return {
      plans: plans.map(toPlanDto),
      pricesTaxExclusive: cfg.pricesTaxExclusive,
      gstRatePercent: cfg.gstRatePercent,
      trial: toPlansTrialDto(cfg, plans),
    };
  }

  /**
   * pa21: every business the caller owns with its plan and status, the
   * owner's trial line, and the migration notice. No account total: each
   * business is billed on its own.
   */
  @Get('businesses')
  @ApiOkResponse({ type: AccountBillingResponseDto })
  businesses(
    @Session() session: UserSession,
  ): Promise<AccountBillingResponseDto> {
    return this.billing.listForOwner(session.user.id);
  }

  /** "Move this plan to…" during the migration comp period (once). */
  @Post('move-plan')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: MovePlanResponseDto })
  movePlan(
    @Session() session: UserSession,
    @Body() dto: MovePlanDto,
  ): Promise<MovePlanResponseDto> {
    return this.billing.movePlan(session.user.id, dto.toBusinessId);
  }

  @Get('me')
  @ApiGoneResponse({ description: 'ENDPOINT_RETIRED' })
  me(): never {
    retired('GET /business/:businessId/billing/subscription');
  }

  @Get('usage')
  @ApiGoneResponse({ description: 'ENDPOINT_RETIRED' })
  usage(): never {
    retired('GET /business/:businessId/billing/usage');
  }

  @Get('business/:businessId')
  @ApiGoneResponse({ description: 'ENDPOINT_RETIRED' })
  businessSubscription(): never {
    retired('GET /business/:businessId/billing/subscription');
  }

  @Post('checkout')
  @ApiGoneResponse({ description: 'ENDPOINT_RETIRED' })
  checkout(): never {
    retired('POST /business/:businessId/billing/checkout');
  }

  @Post('change-plan')
  @ApiGoneResponse({ description: 'ENDPOINT_RETIRED' })
  changePlan(): never {
    retired('POST /business/:businessId/billing/change-plan');
  }

  @Post('cancel')
  @ApiGoneResponse({ description: 'ENDPOINT_RETIRED' })
  cancel(): never {
    retired('POST /business/:businessId/billing/cancel');
  }

  @Post('resume')
  @ApiGoneResponse({ description: 'ENDPOINT_RETIRED' })
  resume(): never {
    retired('POST /business/:businessId/billing/resume');
  }

  @Post('portal')
  @ApiGoneResponse({ description: 'ENDPOINT_RETIRED' })
  portal(): never {
    retired('POST /business/:businessId/billing/portal');
  }
}
