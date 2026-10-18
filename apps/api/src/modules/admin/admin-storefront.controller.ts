import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Param,
  Post,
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
import type { UserSession } from 'src/lib/common';
import { StorefrontService } from 'src/modules/storefront';
import { AdminTwoFactorGuard } from './admin-two-factor.guard';
import {
  AdminResetStorefrontDto,
  AdminResetStorefrontResponseDto,
} from './dto/admin-storefront.dto';

/**
 * Guest page takedowns (GC4, guest-customization-plan §8). Super admin only,
 * with two-step verification, like the rest of the console. Its own
 * controller so the console's large service doesn't grow a storefront
 * dependency.
 */
@Controller('admin/businesses/:id/storefront')
@UsePipes(
  new ValidationPipe({
    transform: true,
    whitelist: true,
    forbidNonWhitelisted: true,
  }),
)
@Roles([USER_ROLES.SUPER_ADMIN])
@UseGuards(AdminTwoFactorGuard)
export class AdminStorefrontController {
  constructor(private readonly storefront: StorefrontService) {}

  /**
   * "Reset guest page branding": clears the cover, announcement, about text,
   * social and extra links and the featured title of one business. A reason
   * code is required; the platform audit row commits with the reset.
   */
  @Post('reset')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOkResponse({ type: AdminResetStorefrontResponseDto })
  reset(
    @Param('id') businessId: string,
    @Body() dto: AdminResetStorefrontDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ): Promise<AdminResetStorefrontResponseDto> {
    const ua: unknown = req.headers['user-agent'];
    const note = dto.note?.trim();
    return this.storefront.resetBranding(
      businessId,
      session.user.id,
      (tx, clearedKeys) =>
        writePlatformAudit(tx, {
          actorUserId: session.user.id,
          action: 'admin.storefront.reset',
          targetType: 'business',
          targetId: businessId,
          restaurantId: businessId,
          reason: note ? `${dto.reasonCode}: ${note}` : dto.reasonCode,
          // Keys and the code only: never the removed owner text or links.
          after: { reasonCode: dto.reasonCode, clearedKeys: [...clearedKeys] },
          ip: req.ip ?? null,
          userAgent: typeof ua === 'string' ? ua : null,
        }),
    );
  }
}
