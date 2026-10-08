import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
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
