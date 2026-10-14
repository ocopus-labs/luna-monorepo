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
import { RemoteApprovalService } from './remote-approval.service';
import { requestDevice } from 'src/lib/auth/device-auth';
import {
  CreateRemoteApprovalDto,
  RemoteApprovalCancelledDto,
  RemoteApprovalCreatedDto,
  RemoteApprovalDecidedDto,
  RemoteApprovalDecisionDto,
  RemoteApprovalPendingListDto,
  RemoteApprovalRequestStatusDto,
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

/** Who works a till and may ask for an approval. */
const TILL_ROLES = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
  USER_ROLES.STAFF,
] as const;

/** Who may decide a remote approval (MANAGER+, brief section 7.2). */
const APPROVER_ROLES = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
] as const;

const approverOf = (
  session: UserSession,
  membership: RequestBusinessUser | undefined,
) => ({
  userId: session.user.id,
  role: membership?.role ?? '',
  memberId: membership?.id ?? null,
});

/**
 * Manager PIN approval at the till (BE-POS-03). Business-scoped: the global
 * BusinessAccessGuard resolves the caller's membership from `:businessId`.
 */
@Controller('business/:businessId')
@UsePipes(new ValidationPipe({ transform: true }))
export class ManagerApprovalController {
  constructor(
    private readonly service: ManagerApprovalService,
    private readonly remote: RemoteApprovalService,
  ) {}

  /** Set or change the caller's own till PIN (managers and owners). */
  @Sanitize()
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
  @Sanitize()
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
  @Sanitize()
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
  @Sanitize()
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

  // ── Remote approval (BE-NAT-01, NAT-08) ───────────────────────────────

  /**
   * The till asks a manager's phone instead of the PIN: a pending request
   * for this exact discount. E8 goes to eligible approvers (no amounts);
   * the business room hears `approval:changed` with the id and status.
   */
  @Sanitize()
  @Post('manager-approvals/requests')
  @HttpCode(HttpStatus.CREATED)
  @ApiOkResponse({ type: RemoteApprovalCreatedDto })
  @BusinessRoles(...TILL_ROLES)
  @Throttle({
    short: { ttl: 1000, limit: 2 },
    medium: { ttl: 60000, limit: 10 },
  })
  createRemote(
    @Param('businessId') businessId: string,
    @Body() dto: CreateRemoteApprovalDto,
    @Session() session: UserSession,
    @Req() req: any,
  ): Promise<RemoteApprovalCreatedDto> {
    return this.remote.create(businessId, session.user.id, dto, contextOf(req));
  }

  /** The till's own request (poll fallback when the socket is down). */
  @Get('manager-approvals/requests/:requestId')
  @ApiOkResponse({ type: RemoteApprovalRequestStatusDto })
  @BusinessRoles(...TILL_ROLES)
  getRemote(
    @Param('businessId') businessId: string,
    @Param('requestId') requestId: string,
    @Session() session: UserSession,
  ): Promise<RemoteApprovalRequestStatusDto> {
    return this.remote.getOwn(businessId, session.user.id, requestId);
  }

  /**
   * Once approved, the requesting cashier exchanges it (once) for the same
   * two-minute, single-use `approvalToken` the PIN path returns.
   */
  @Sanitize()
  @Post('manager-approvals/requests/:requestId/claim')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: ManagerApprovalResponseDto })
  @BusinessRoles(...TILL_ROLES)
  @Throttle({
    short: { ttl: 1000, limit: 2 },
    medium: { ttl: 60000, limit: 15 },
  })
  claimRemote(
    @Param('businessId') businessId: string,
    @Param('requestId') requestId: string,
    @Session() session: UserSession,
    @Req() req: any,
  ): Promise<ManagerApprovalResponseDto> {
    return this.remote.claim(
      businessId,
      session.user.id,
      requestId,
      contextOf(req),
    );
  }

  /** The requesting cashier withdraws a pending request. */
  @Sanitize()
  @Post('manager-approvals/requests/:requestId/cancel')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: RemoteApprovalCancelledDto })
  @BusinessRoles(...TILL_ROLES)
  cancelRemote(
    @Param('businessId') businessId: string,
    @Param('requestId') requestId: string,
    @Session() session: UserSession,
    @Req() req: any,
  ): Promise<RemoteApprovalCancelledDto> {
    return this.remote.cancel(
      businessId,
      session.user.id,
      requestId,
      contextOf(req),
    );
  }

  /** Owner home's approvals inbox: pending, unexpired requests here. */
  @Get('manager-approvals/pending')
  @ApiOkResponse({ type: RemoteApprovalPendingListDto })
  @BusinessRoles(...APPROVER_ROLES)
  async listPending(
    @Param('businessId') businessId: string,
    @Session() session: UserSession,
  ): Promise<RemoteApprovalPendingListDto> {
    return {
      requests: await this.remote.listPending(businessId, session.user.id),
    };
  }

  /**
   * Approve from a phone. Needs fresh re-auth (`reauth.method`): `device`
   * (biometric-unlocked, signed by the approver's own phone), `password`,
   * or `session` (signed in within 5 minutes); otherwise 403
   * `REAUTH_REQUIRED` listing the methods this request can use. Single-use
   * and idempotent; audited.
   */
  // No @Sanitize(): it would strip `<…>` out of the re-auth password.
  @Post('manager-approvals/:requestId/approve')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: RemoteApprovalDecidedDto })
  @BusinessRoles(...APPROVER_ROLES)
  @Throttle({
    short: { ttl: 1000, limit: 2 },
    medium: { ttl: 60000, limit: 10 },
  })
  approveRemote(
    @Param('businessId') businessId: string,
    @Param('requestId') requestId: string,
    @Body() dto: RemoteApprovalDecisionDto,
    @Session() session: UserSession,
    @CurrentBusinessUser() membership: RequestBusinessUser,
    @Req() req: any,
  ): Promise<RemoteApprovalDecidedDto> {
    return this.remote.approve(
      businessId,
      approverOf(session, membership),
      requestId,
      dto,
      { session: session.session ?? null, device: requestDevice(req) },
      contextOf(req),
    );
  }

  /** Deny from a phone (no re-auth: it can only take a discount away). */
  @Sanitize()
  @Post('manager-approvals/:requestId/reject')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: RemoteApprovalDecidedDto })
  @BusinessRoles(...APPROVER_ROLES)
  @Throttle({
    short: { ttl: 1000, limit: 2 },
    medium: { ttl: 60000, limit: 20 },
  })
  rejectRemote(
    @Param('businessId') businessId: string,
    @Param('requestId') requestId: string,
    @Session() session: UserSession,
    @CurrentBusinessUser() membership: RequestBusinessUser,
    @Req() req: any,
  ): Promise<RemoteApprovalDecidedDto> {
    return this.remote.deny(
      businessId,
      approverOf(session, membership),
      requestId,
      contextOf(req),
    );
  }
}
