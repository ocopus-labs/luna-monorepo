import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
} from '@nestjs/common';
import { ApiOkResponse } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { AllowAnonymous, Session } from '@thallesp/nestjs-better-auth';
import type { UserSession } from 'src/lib/common';
import { TeamInvitationService } from './team-invitation.service';
import {
  InvitationAcceptResponseDto,
  InvitationPreviewResponseDto,
  MyInvitationsResponseDto,
} from './dto';

/**
 * The invitation link's two calls (BE-TEAM-06), outside any business scope:
 * the token is the credential. The preview is public so the accept page can
 * show the business, the role and the invited email before sign-in; accepting
 * needs the signed-in account whose verified email was invited.
 */
@Controller('invitations')
export class InvitationController {
  constructor(private readonly invitations: TeamInvitationService) {}

  /** CQ-22 (V-25): open invitations for this account's verified email. Before `:token`. */
  @Get('mine')
  @Throttle({ medium: { ttl: 60000, limit: 30 } })
  @ApiOkResponse({ type: MyInvitationsResponseDto })
  async mine(
    @Session() session: UserSession,
  ): Promise<MyInvitationsResponseDto> {
    return { invitations: await this.invitations.listMine(session.user.id) };
  }

  /** CQ-22 (V-25): accept one of those from the account home. */
  @Post('mine/:id/accept')
  @HttpCode(HttpStatus.OK)
  @Throttle({
    short: { ttl: 1000, limit: 2 },
    medium: { ttl: 60000, limit: 10 },
  })
  @ApiOkResponse({ type: InvitationAcceptResponseDto })
  acceptMine(
    @Param('id', ParseUUIDPipe) id: string,
    @Session() session: UserSession,
    @Req() req: { ip?: string; headers?: Record<string, unknown> },
  ): Promise<InvitationAcceptResponseDto> {
    return this.invitations.acceptMine(id, session.user.id, {
      ipAddress: req.ip,
      userAgent: req.headers?.['user-agent'] as string | undefined,
    });
  }

  @Get(':token')
  @AllowAnonymous()
  @Throttle({
    short: { ttl: 1000, limit: 3 },
    medium: { ttl: 60000, limit: 30 },
  })
  @ApiOkResponse({ type: InvitationPreviewResponseDto })
  async preview(
    @Param('token') token: string,
  ): Promise<InvitationPreviewResponseDto> {
    return { invitation: await this.invitations.preview(token) };
  }

  @Post(':token/accept')
  @HttpCode(HttpStatus.OK)
  @Throttle({
    short: { ttl: 1000, limit: 2 },
    medium: { ttl: 60000, limit: 10 },
  })
  @ApiOkResponse({ type: InvitationAcceptResponseDto })
  accept(
    @Param('token') token: string,
    @Session() session: UserSession,
    @Req() req: { ip?: string; headers?: Record<string, unknown> },
  ): Promise<InvitationAcceptResponseDto> {
    return this.invitations.accept(token, session.user.id, {
      ipAddress: req.ip,
      userAgent: req.headers?.['user-agent'] as string | undefined,
    });
  }
}
