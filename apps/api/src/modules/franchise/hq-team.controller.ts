import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import {
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
} from '@nestjs/swagger';
import { Session } from '@thallesp/nestjs-better-auth';
import { ActorThrottle, Sanitize, UserSession } from 'src/lib/common';
import {
  CreateMemberInviteDto,
  HqActivityQueryDto,
  HqActivityResponseDto,
  HqActivityVerifyResponseDto,
  MemberInviteAcceptedResponseDto,
  MemberInviteCodeDto,
  MemberInviteConsentResponseDto,
  MemberInviteCreatedResponseDto,
  MemberInviteListResponseDto,
} from './dto/hq-team.dto';
import { HqTeamService } from './hq-team.service';
import { CODE_IP_THROTTLE, CODE_THROTTLE } from './outlet-lifecycle.controller';

/** Verifying the chain walks every row: a few times a minute is plenty. */
const VERIFY_THROTTLE = { default: { limit: 3, ttl: 60_000 } };

/**
 * RX-42 HQ Team invites and Activity (franchise-plan §5). Redeeming an
 * invite shares the per-person code budget with join and transfer codes.
 * Listed after `OutletLifecycleController` and before `FranchiseController`
 * so the literal `invites/*` routes win over `:id` ones.
 */
@Controller('franchise')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
@Sanitize()
export class HqTeamController {
  constructor(private readonly team: HqTeamService) {}

  // ── Invitee ────────────────────────────────────────────────────────

  /** What accepting this HQ invite means (brand, role, outlets). */
  @Post('invites/preview')
  @HttpCode(HttpStatus.OK)
  @Throttle(CODE_IP_THROTTLE)
  @ActorThrottle(CODE_THROTTLE)
  @ApiOperation({ summary: 'Preview an HQ member invite' })
  @ApiOkResponse({ type: MemberInviteConsentResponseDto })
  async previewInvite(
    @Body() dto: MemberInviteCodeDto,
    @Session() session: UserSession,
  ): Promise<MemberInviteConsentResponseDto> {
    return {
      consent: await this.team.previewInvite(session.user.id, dto.code),
    };
  }

  /** Join the brand's HQ in the invited role. */
  @Post('invites/accept')
  @HttpCode(HttpStatus.OK)
  @Throttle(CODE_IP_THROTTLE)
  @ActorThrottle(CODE_THROTTLE)
  @ApiOperation({ summary: 'Accept an HQ member invite' })
  @ApiOkResponse({ type: MemberInviteAcceptedResponseDto })
  async acceptInvite(
    @Body() dto: MemberInviteCodeDto,
    @Session() session: UserSession,
  ): Promise<MemberInviteAcceptedResponseDto> {
    return { member: await this.team.acceptInvite(session.user.id, dto.code) };
  }

  // ── HQ: member invites (owners) ────────────────────────────────────

  @Post(':id/invites')
  @ApiOperation({ summary: 'Invite a person to the brand HQ' })
  @ApiCreatedResponse({ type: MemberInviteCreatedResponseDto })
  async createInvite(
    @Param('id') id: string,
    @Body() dto: CreateMemberInviteDto,
    @Session() session: UserSession,
  ): Promise<MemberInviteCreatedResponseDto> {
    return { invite: await this.team.createInvite(id, session.user.id, dto) };
  }

  @Get(':id/invites')
  @ApiOperation({ summary: "The brand's HQ member invites" })
  @ApiOkResponse({ type: MemberInviteListResponseDto })
  async listInvites(
    @Param('id') id: string,
    @Session() session: UserSession,
  ): Promise<MemberInviteListResponseDto> {
    return { invites: await this.team.listInvites(id, session.user.id) };
  }

  @Delete(':id/invites/:inviteId')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Revoke an HQ member invite' })
  async revokeInvite(
    @Param('id') id: string,
    @Param('inviteId') inviteId: string,
    @Session() session: UserSession,
  ): Promise<{ revoked: boolean }> {
    await this.team.revokeInvite(id, inviteId, session.user.id);
    return { revoked: true };
  }

  // ── HQ: activity ───────────────────────────────────────────────────

  @Get(':id/activity')
  @ApiOperation({ summary: "The brand's HQ changes (paged)" })
  @ApiOkResponse({ type: HqActivityResponseDto })
  async activity(
    @Param('id') id: string,
    @Query() query: HqActivityQueryDto,
    @Session() session: UserSession,
  ): Promise<HqActivityResponseDto> {
    return this.team.activity(id, session.user.id, query);
  }

  @Post(':id/activity/verify')
  @HttpCode(HttpStatus.OK)
  @Throttle(VERIFY_THROTTLE)
  @ApiOperation({ summary: "Check the brand's HQ audit chain (owners)" })
  @ApiOkResponse({ type: HqActivityVerifyResponseDto })
  async verify(
    @Param('id') id: string,
    @Session() session: UserSession,
  ): Promise<HqActivityVerifyResponseDto> {
    return { chain: await this.team.verifyActivity(id, session.user.id) };
  }
}
