import {
  Controller,
  Get,
  Query,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { Session } from '@thallesp/nestjs-better-auth';
import { AccountService } from './account.service';
import { ApiOkResponse } from '@nestjs/swagger';
import {
  AccountDashboardResponseDto,
  BusinessSummariesResponseDto,
  OutletsTodayResponseDto,
  GetAccountDashboardDto,
  ImpersonationStatusResponseDto,
  SupportAccessResponseDto,
} from './dto';
import { Sanitize, UserSession } from 'src/lib/common';

/**
 * Account-level (cross-business) reporting.
 *
 * Deliberately **not** business-scoped: these endpoints roll up every outlet
 * the caller belongs to, so there is no `:businessId` param.
 *
 * Two consequences worth stating, because both are easy to get wrong here:
 *
 * 1. `BusinessAccessGuard` short-circuits on routes with no `:businessId`, and
 *    so do `RolesGuard` and `FeatureAccessGuard`. `@BusinessRoles()` /
 *    `@RequirePermission()` would be **silently ignored** on this controller --
 *    they would read like access control while enforcing nothing. Authorisation
 *    is instead done in the service, which resolves the outlet set from
 *    `BusinessUser` and scopes every query to it.
 * 2. There is no `@HttpCacheTTL` here. That interceptor keys purely on the
 *    request URL, so on a path with no tenant discriminator it would serve the
 *    first caller's portfolio to every subsequent caller. The summary endpoint
 *    caches inside the service under the user id instead.
 */
@Controller('account')
@UsePipes(new ValidationPipe({ transform: true }))
@Sanitize()
export class AccountController {
  constructor(private readonly accountService: AccountService) {}

  @Get('dashboard')
  @ApiOkResponse({ type: AccountDashboardResponseDto })
  async getDashboard(
    @Query() query: GetAccountDashboardDto,
    @Session() session: UserSession,
  ): Promise<AccountDashboardResponseDto> {
    const dashboard = await this.accountService.getAccountDashboard(
      session.user.id,
      query.period ?? '7d',
    );
    return { dashboard };
  }

  /**
   * The home's multi-outlet strip (an08): each outlet today on its own
   * clock and currency; money only where the caller's role there allows.
   */
  @Get('outlets/today')
  @ApiOkResponse({ type: OutletsTodayResponseDto })
  getOutletsToday(
    @Session() session: UserSession,
  ): Promise<OutletsTodayResponseDto> {
    return this.accountService.getOutletsToday(session.user.id);
  }

  @Get('businesses/summary')
  @ApiOkResponse({ type: BusinessSummariesResponseDto })
  async getBusinessesSummary(
    @Session() session: UserSession,
  ): Promise<BusinessSummariesResponseDto> {
    const summaries = await this.accountService.getBusinessSummaries(
      session.user.id,
    );
    return { summaries };
  }

  /**
   * Whether the current session is an admin impersonation (BE-08). Every
   * protected shell renders its banner from this, never from a cookie. Not
   * business-scoped and keyed to the caller's own session id.
   */
  /**
   * Support sessions on the caller's own account, newest first (platform-
   * admin brief §9, D16): the transparency half of support access.
   */
  @Get('support-access')
  @ApiOkResponse({ type: SupportAccessResponseDto })
  async getSupportAccess(
    @Session() session: UserSession,
  ): Promise<SupportAccessResponseDto> {
    return {
      sessions: await this.accountService.getSupportAccess(session.user.id),
    };
  }

  @Get('impersonation')
  @ApiOkResponse({ type: ImpersonationStatusResponseDto })
  async getImpersonation(
    @Session() session: UserSession,
  ): Promise<ImpersonationStatusResponseDto> {
    return {
      impersonation: await this.accountService.getImpersonationState(
        session.session?.id,
      ),
    };
  }
}
