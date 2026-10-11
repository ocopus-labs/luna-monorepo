import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
  Query,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { ApiOkResponse, ApiQuery } from '@nestjs/swagger';
import { Session } from '@thallesp/nestjs-better-auth';
import {
  AllowInactiveBusiness,
  BusinessRoles,
  CurrentBusinessUser,
  UserSession,
} from 'src/lib/common';
import type { RequestBusinessUser } from 'src/lib/common/types/business-user.type';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { BusinessBillingService } from './business-billing.service';
import { UsageTrackingService } from './usage-tracking.service';
import { PLATFORM_INVOICE_READERS } from '../platform-invoice';
import {
  BillingActionResultDto,
  BillingDetailsResponseDto,
  BillingInvoicesResponseDto,
  BusinessCheckoutDto,
  BusinessCheckoutResponseDto,
  BusinessPlanSlugDto,
  CheckoutConfirmDto,
  CheckoutConfirmResponseDto,
  BusinessPortalResponseDto,
  BusinessBillingStateResponseDto,
  BusinessUsageResponseDto,
  ChangePlanResultDto,
  UpdateBillingDetailsDto,
} from './dto/business-billing.dto';

/**
 * Owners manage; managers read the plan and status (D21). The accountant
 * reads them too, so Billing opens for it with the invoices (BE-INV-09),
 * read-only.
 */
const BILLING_MANAGERS = [
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.FRANCHISE_OWNER,
] as const;
const BILLING_READERS = [
  ...BILLING_MANAGERS,
  USER_ROLES.MANAGER,
  USER_ROLES.ACCOUNTANT,
] as const;

/**
 * Reads, cancel and the portal stay open for an inactive business
 * (@AllowInactiveBusiness); starting or changing a paid plan doesn't.
 *
 * Per-business plan and billing (platform-admin brief §12.1), replacing the
 * account-scoped `/subscription/*` routes. The global guards prove the
 * caller's membership of `:businessId`; every query below is scoped to it.
 */
@Controller('business/:businessId/billing')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
export class BusinessBillingController {
  constructor(
    private readonly billing: BusinessBillingService,
    private readonly usage: UsageTrackingService,
  ) {}

  private actor(session: UserSession) {
    return {
      id: session.user.id,
      email: session.user.email,
      name: session.user.name,
    };
  }

  /** Entitlement + row, uncached. `canManage` is false for managers. */
  @Get('subscription')
  @AllowInactiveBusiness()
  @BusinessRoles(...BILLING_READERS)
  @ApiOkResponse({ type: BusinessBillingStateResponseDto })
  async subscription(
    @Param('businessId') businessId: string,
    @CurrentBusinessUser() member: RequestBusinessUser,
  ): Promise<BusinessBillingStateResponseDto> {
    const canManage = (BILLING_MANAGERS as readonly string[]).includes(
      member.role,
    );
    return {
      subscription: await this.billing.getSubscription(businessId, {
        canManage,
      }),
    };
  }

  /** Team seats and orders this IST month against the plan. */
  @Get('usage')
  @AllowInactiveBusiness()
  @BusinessRoles(...BILLING_READERS)
  @ApiOkResponse({ type: BusinessUsageResponseDto })
  usageFor(
    @Param('businessId') businessId: string,
  ): Promise<BusinessUsageResponseDto> {
    return this.usage.getBusinessUsage(businessId);
  }

  /**
   * Subscription payments with their GST documents (Dodo's, or ours and
   * their credit notes), newest first, 20 per page. Owners and the
   * accountant (read-only, BE-INV-09); the PDF is PlatformInvoiceController.
   */
  @Get('invoices')
  @AllowInactiveBusiness()
  @BusinessRoles(...PLATFORM_INVOICE_READERS)
  @ApiQuery({ name: 'cursor', required: false })
  @ApiOkResponse({ type: BillingInvoicesResponseDto })
  invoices(
    @Param('businessId') businessId: string,
    @Query('cursor') cursor?: string,
  ): Promise<BillingInvoicesResponseDto> {
    return this.billing.listInvoices(businessId, cursor || undefined);
  }

  @Get('billing-details')
  @AllowInactiveBusiness()
  @BusinessRoles(...BILLING_MANAGERS)
  @ApiOkResponse({ type: BillingDetailsResponseDto })
  async details(
    @Param('businessId') businessId: string,
  ): Promise<BillingDetailsResponseDto> {
    return { details: await this.billing.getBillingDetails(businessId) };
  }

  /**
   * GSTIN, legal name, state, address and pincode (BE-INV-12), for future
   * invoices; PATCHed onto Dodo while it is the gateway.
   */
  @Put('billing-details')
  @BusinessRoles(...BILLING_MANAGERS)
  @ApiOkResponse({ type: BillingDetailsResponseDto })
  async updateDetails(
    @Param('businessId') businessId: string,
    @Body() dto: UpdateBillingDetailsDto,
    @Session() session: UserSession,
  ): Promise<BillingDetailsResponseDto> {
    return {
      details: await this.billing.updateBillingDetails(
        businessId,
        this.actor(session),
        dto,
      ),
    };
  }

  /**
   * Start a checkout for this business. Only from Free, trial or comp:
   * `ALREADY_SUBSCRIBED` (409) when it already pays, `CHECKOUT_IN_PROGRESS`
   * (409) while another checkout is open. The return URL is the server's.
   */
  @Post('checkout')
  @BusinessRoles(...BILLING_MANAGERS)
  @ApiOkResponse({ type: BusinessCheckoutResponseDto })
  @HttpCode(HttpStatus.OK)
  checkout(
    @Param('businessId') businessId: string,
    @Body() dto: BusinessCheckoutDto,
    @Session() session: UserSession,
  ): Promise<BusinessCheckoutResponseDto> {
    return this.billing.checkout(
      businessId,
      this.actor(session),
      dto.planSlug,
      dto.interval ?? 'month',
    );
  }

  /**
   * The Checkout.js handler response (BE-RZP-06). The signature is verified
   * (timing-safe) and recorded for the "Confirming…" screen only; the plan
   * changes when Razorpay's webhook (or our own fetch) says so, so a forged
   * success never activates anything. `CHECKOUT_NOT_FOUND` (404) for a
   * subscription this business didn't start, `CHECKOUT_SIGNATURE_INVALID`
   * (400) for a bad signature.
   */
  @Post('checkout/confirm')
  @BusinessRoles(...BILLING_MANAGERS)
  @ApiOkResponse({ type: CheckoutConfirmResponseDto })
  @HttpCode(HttpStatus.OK)
  confirmCheckout(
    @Param('businessId') businessId: string,
    @Body() dto: CheckoutConfirmDto,
    @Session() session: UserSession,
  ): Promise<CheckoutConfirmResponseDto> {
    return this.billing.confirmCheckout(businessId, this.actor(session), dto);
  }

  /** Upgrade now (prorated) or downgrade at the next billing date. Never a checkout. */
  @Post('change-plan')
  @BusinessRoles(...BILLING_MANAGERS)
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: ChangePlanResultDto })
  changePlan(
    @Param('businessId') businessId: string,
    @Body() dto: BusinessPlanSlugDto,
    @Session() session: UserSession,
  ): Promise<ChangePlanResultDto> {
    return this.billing.changePlan(
      businessId,
      this.actor(session),
      dto.planSlug,
    );
  }

  /** "Keep <plan>": drop a scheduled downgrade. */
  @Delete('change-plan/scheduled')
  @BusinessRoles(...BILLING_MANAGERS)
  @HttpCode(HttpStatus.NO_CONTENT)
  async cancelScheduled(
    @Param('businessId') businessId: string,
    @Session() session: UserSession,
  ): Promise<void> {
    await this.billing.cancelScheduledChange(businessId, this.actor(session));
  }

  /** Cancel at the end of the paid period (Dodo first, then us). */
  @Post('cancel')
  @AllowInactiveBusiness()
  @BusinessRoles(...BILLING_MANAGERS)
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: BillingActionResultDto })
  cancel(
    @Param('businessId') businessId: string,
    @Session() session: UserSession,
  ): Promise<BillingActionResultDto> {
    return this.billing.cancel(businessId, this.actor(session));
  }

  @Post('resume')
  @BusinessRoles(...BILLING_MANAGERS)
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: BillingActionResultDto })
  resume(
    @Param('businessId') businessId: string,
    @Session() session: UserSession,
  ): Promise<BillingActionResultDto> {
    return this.billing.resume(businessId, this.actor(session));
  }

  /** Dodo's customer portal (payment method, past invoices). */
  @Post('portal')
  @AllowInactiveBusiness()
  @BusinessRoles(...BILLING_MANAGERS)
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: BusinessPortalResponseDto })
  portal(
    @Param('businessId') businessId: string,
    @Session() session: UserSession,
  ): Promise<BusinessPortalResponseDto> {
    return this.billing.portal(businessId, this.actor(session));
  }
}
