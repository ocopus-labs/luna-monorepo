import { ApiOkResponse } from '@nestjs/swagger';
import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Req,
  UsePipes,
  ValidationPipe,
  UseInterceptors,
} from '@nestjs/common';
import { GuestContactInterceptor } from 'src/lib/common';
import type { Request } from 'express';
import {
  BusinessRoles,
  RequireBusinessFeature,
  Session,
  type UserSession,
} from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { SyncReviewService } from './sync-review.service';
import {
  ResolveSyncReviewDto,
  ResolveSyncReviewResponseDto,
  SyncReviewListResponseDto,
  SyncReviewQueryDto,
} from './dto';

/**
 * Orders › Offline review (OFF-04, offline-write-brief §4.8, §12.4,
 * BE-OFF-09). MANAGER and up: the rows carry order totals (the staff money
 * rule), and acknowledging is a manager's call. Feature `pos`, like the sync
 * endpoint that produces the flags.
 */
@UseInterceptors(GuestContactInterceptor)
@Controller('business/:businessId/sync/reviews')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
export class SyncReviewController {
  constructor(private readonly reviews: SyncReviewService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  @RequireBusinessFeature('pos')
  @ApiOkResponse({ type: SyncReviewListResponseDto })
  list(
    @Param('businessId') businessId: string,
    @Query() query: SyncReviewQueryDto,
  ): Promise<SyncReviewListResponseDto> {
    return this.reviews.list(businessId, query);
  }

  @Post(':orderId/resolve')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  @RequireBusinessFeature('pos')
  @ApiOkResponse({ type: ResolveSyncReviewResponseDto })
  resolve(
    @Param('businessId') businessId: string,
    @Param('orderId') orderId: string,
    @Body() dto: ResolveSyncReviewDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ): Promise<ResolveSyncReviewResponseDto> {
    const ua = req.headers['user-agent'];
    return this.reviews.resolve(businessId, orderId, dto.flags, session.user.id, {
      ipAddress: req.ip,
      userAgent: typeof ua === 'string' ? ua.slice(0, 500) : undefined,
    });
  }
}
