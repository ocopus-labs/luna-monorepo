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
  Req,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { Session } from '@thallesp/nestjs-better-auth';
import { Throttle } from '@nestjs/throttler';
import { ApiOkResponse } from '@nestjs/swagger';
import {
  BusinessRoles,
  CurrentBusinessUser,
  Sanitize,
  UserSession,
  type RequestBusinessUser,
} from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { ManagerApprovalService } from './manager-approval.service';
import { requestDevice } from 'src/lib/auth/device-auth';
import {
  KioskExitApprovalDto,
  KioskExitApprovalResponseDto,
  ManagerApprovalResponseDto,
  ManagerApproverListResponseDto,
  ManagerPinSetResponseDto,
  ManagerPinStatusDto,
  RequestManagerApprovalDto,
  SetManagerPinDto,
} from './dto';

const contextOf = (req: {
  ip?: string;
  headers?: Record<string, unknown>;
}) => ({
  ipAddress: req.ip,
  userAgent: req.headers?.['user-agent'] as string | undefined,
});

/**
 * Manager PIN approval at the till (BE-POS-03). Business-scoped: the global
 * BusinessAccessGuard resolves the caller's membership from `:businessId`.
 */
@Controller('business/:businessId')
@UsePipes(new ValidationPipe({ transform: true }))
@Sanitize()
export class ManagerApprovalController {
  constructor(private readonly service: ManagerApprovalService) {}

  /** Set or change the caller's own till PIN (managers and owners). */
  @Put('manager-pin')
  @ApiOkResponse({ type: ManagerPinSetResponseDto })
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  @Throttle({
    short: { ttl: 1000, limit: 2 },
    medium: { ttl: 60000, limit: 10 },
  })
  setOwnPin(
    @Param('businessId') businessId: string,
    @Body() dto: SetManagerPinDto,
    @Session() session: UserSession,
    @Req() req: any,
  ): Promise<ManagerPinSetResponseDto> {
    return this.service.setOwnPin(
      businessId,
      session.user.id,
      dto,
      contextOf(req),
    );
  }

  /** The caller's own PIN state: set, when, locked (BE-TEAM-28). */
  @Get('manager-pin/status')
  @ApiOkResponse({ type: ManagerPinStatusDto })
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  getOwnStatus(
    @Param('businessId') businessId: string,
    @Session() session: UserSession,
  ): Promise<ManagerPinStatusDto> {
    return this.service.getOwnStatus(businessId, session.user.id);
  }

  /** An owner clears a member's PIN. */
  @Delete('manager-pin/:memberId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
  )
  async resetPin(
    @Param('businessId') businessId: string,
    @Param('memberId') memberId: string,
    @Session() session: UserSession,
    @CurrentBusinessUser() membership: RequestBusinessUser,
    @Req() req: any,
  ): Promise<void> {
    await this.service.resetPin(
      businessId,
      session.user.id,
      memberId,
      contextOf(req),
      membership.role,
    );
  }

  /** Managers who can approve here (for the cashier's picker). */
  @Get('manager-pin/approvers')
  @ApiOkResponse({ type: ManagerApproverListResponseDto })
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  async listApprovers(
    @Param('businessId') businessId: string,
  ): Promise<ManagerApproverListResponseDto> {
    return { approvers: await this.service.listApprovers(businessId) };
  }

  /**
   * A manager enters their PIN on the cashier's device; a correct PIN returns
   * a two-minute, single-use `approvalToken` for this exact discount.
   */
  @Post('manager-approvals')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: ManagerApprovalResponseDto })
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  @Throttle({
    short: { ttl: 1000, limit: 2 },
    medium: { ttl: 60000, limit: 15 },
  })
  approve(
    @Param('businessId') businessId: string,
    @Body() dto: RequestManagerApprovalDto,
    @Session() session: UserSession,
    @Req() req: any,
  ) {
    return this.service.approve(
      businessId,
      session.user.id,
      dto,
      contextOf(req),
    );
  }

  /**
   * Leave kiosk on a shared device (NAT-06): the manager picks their name and
   * types their PIN on the locked device. A correct PIN answers 200 and the
   * device stops its lock task; wrong PINs count toward the same five-strike
   * lock as discount approvals. Nothing is issued and the PIN is never kept.
   */
  @Post('manager-approvals/kiosk-exit')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: KioskExitApprovalResponseDto })
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  @Throttle({
    short: { ttl: 1000, limit: 2 },
    medium: { ttl: 60000, limit: 15 },
  })
  approveKioskExit(
    @Param('businessId') businessId: string,
    @Body() dto: KioskExitApprovalDto,
    @Session() session: UserSession,
    @Req() req: any,
  ): Promise<KioskExitApprovalResponseDto> {
    return this.service.approveKioskExit(
      businessId,
      session.user.id,
      dto,
      requestDevice(req),
      contextOf(req),
    );
  }
}
