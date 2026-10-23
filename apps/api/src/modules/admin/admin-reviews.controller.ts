import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseEnumPipe,
  Post,
  Query,
  Req,
  UseGuards,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { ApiOkResponse } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Roles, Session } from '@thallesp/nestjs-better-auth';
import type { Request } from 'express';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { writePlatformAudit } from 'src/lib/billing/platform-audit';
import { scrubContactDetails, type UserSession } from 'src/lib/common';
import {
  AdminHiddenReviewListResponseDto,
  AdminHiddenReviewQueryDto,
  AdminRestoredReviewListResponseDto,
  AdminRestoredReviewQueryDto,
  BusinessReviewService,
  ReviewModerationResultDto,
  RestoreReviewDto,
} from 'src/modules/review';
import { AdminTwoFactorGuard } from './admin-two-factor.guard';

/**
 * Hidden guest reviews (CX8, consumer-pages-plan v2 §7.3): owners and
 * managers hide with a listed reason, no pre-approval; a platform admin can
 * see every hidden review and restore one. Super admin only, with two-step
 * verification, like the rest of the console.
 */
@Controller('admin/reviews')
@UsePipes(
  new ValidationPipe({
    transform: true,
    whitelist: true,
    forbidNonWhitelisted: true,
  }),
)
@Roles([USER_ROLES.SUPER_ADMIN])
@UseGuards(AdminTwoFactorGuard)
export class AdminReviewsController {
  constructor(private readonly reviews: BusinessReviewService) {}

  /** Hidden visit reviews and dish ratings, newest hide first, with filters. */
  @Get('hidden')
  @ApiOkResponse({ type: AdminHiddenReviewListResponseDto })
  hidden(
    @Query() query: AdminHiddenReviewQueryDto,
  ): Promise<AdminHiddenReviewListResponseDto> {
    return this.reviews.adminHidden(query);
  }

  /**
   * Reviews a business un-hid in the last 90 days (QA-8 P3-10), so a
   * hide-then-restore stays visible after it leaves the hidden queue.
   */
  @Get('restored')
  @ApiOkResponse({ type: AdminRestoredReviewListResponseDto })
  restoredByBusiness(
    @Query() query: AdminRestoredReviewQueryDto,
  ): Promise<AdminRestoredReviewListResponseDto> {
    return this.reviews.adminRestoredByBusiness(query);
  }

  /** Restore a hidden review; the platform audit row commits with it. */
  @Post(':kind/:id/restore')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOkResponse({ type: ReviewModerationResultDto })
  restore(
    @Param('kind', new ParseEnumPipe({ visit: 'visit', dish: 'dish' }))
    kind: 'visit' | 'dish',
    @Param('id') id: string,
    @Body() dto: RestoreReviewDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    const ua: unknown = req.headers['user-agent'];
    const userAgent = typeof ua === 'string' ? ua.slice(0, 500) : null;
    // Free text: a name or number typed into it is scrubbed (PR-1 rule).
    const note = dto.note?.trim() ? scrubContactDetails(dto.note.trim()) : null;
    return this.reviews.adminRestore(
      kind,
      id,
      { userId: session.user.id, ip: req.ip ?? null, userAgent },
      (tx, restaurantId, previousReason) =>
        writePlatformAudit(tx, {
          actorUserId: session.user.id,
          action: 'admin.review.restore',
          targetType: 'review',
          targetId: id,
          restaurantId,
          reason: note,
          // Ids and codes only: never the review's text.
          after: { kind, previousReason },
          ip: req.ip ?? null,
          userAgent,
        }),
    );
  }
}
