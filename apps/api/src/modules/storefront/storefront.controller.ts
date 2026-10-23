import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
  Req,
  UploadedFile,
  UseInterceptors,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import {
  ApiBody,
  ApiConsumes,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiPayloadTooLargeResponse,
  ApiUnsupportedMediaTypeResponse,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Session } from '@thallesp/nestjs-better-auth';
import { STOREFRONT_EDITOR_ROLES } from '@ocopus/domain';
import { BusinessRoles, UserSession } from 'src/lib/common';
import type { GuestFeatureState } from 'src/lib/billing';
import {
  ImageFileInterceptor,
  UploadedImageResponseDto,
  type UploadedImageFile,
} from 'src/modules/media';
import { StorefrontService } from './storefront.service';
import {
  StorefrontCoverUploadDto,
  StorefrontSettingsResponseDto,
  UpdateStorefrontSettingsDto,
} from './dto/storefront-settings.dto';

interface StorefrontRequest {
  ip?: string;
  headers?: Record<string, string | string[] | undefined>;
  /** BusinessAccessGuard: the business's cached access state (tier, grants). */
  businessUser?: { restaurant?: unknown };
}

/** The plan inputs BusinessAccessGuard cached for this business. */
const accessOf = (req: StorefrontRequest) =>
  (req.businessUser?.restaurant ?? null) as GuestFeatureState | null;

/**
 * Settings › Guest pages (guest-customization-plan §6.1): the look, links,
 * announcement and featured dishes of the QR table page and the online
 * store. Every plan (decision Q1: no feature gate). Read and write are both
 * `STOREFRONT_EDITOR_ROLES` (owners and managers, decision Q2), set on the
 * class so a handler added later can't be open to every member. Guests get
 * the public slice inside the payloads they already load, never this route.
 *
 * No `@Sanitize()` here on purpose (GC4): it strips anything between `<` and
 * `>` before validation, so "Kids <12 eat free" lost text and the saved copy
 * differed from the preview. Every text field is plain text: the service runs
 * `cleanGuestText` (control and bidi characters out, length caps) and the
 * guest pages render it as text nodes, never `{@html}`.
 */
@Controller('business/:businessId/storefront')
@BusinessRoles(...STOREFRONT_EDITOR_ROLES)
@UsePipes(
  new ValidationPipe({
    transform: true,
    whitelist: true,
    forbidNonWhitelisted: true,
  }),
)
export class StorefrontSettingsController {
  constructor(private readonly storefront: StorefrontService) {}

  @Get('settings')
  @ApiOkResponse({ type: StorefrontSettingsResponseDto })
  get(
    @Param('businessId') businessId: string,
    @Req() req: StorefrontRequest,
  ): Promise<StorefrontSettingsResponseDto> {
    return this.storefront.get(businessId, accessOf(req));
  }

  @Put('settings')
  // A settings save, not a hot path: 20 a minute per client.
  @Throttle({ long: { ttl: 60000, limit: 20 } })
  @ApiOkResponse({ type: StorefrontSettingsResponseDto })
  update(
    @Param('businessId') businessId: string,
    @Body() dto: UpdateStorefrontSettingsDto,
    @Session() session: UserSession,
    @Req() req: StorefrontRequest,
  ): Promise<StorefrontSettingsResponseDto> {
    const agent = req.headers?.['user-agent'];
    return this.storefront.update(
      businessId,
      dto,
      {
        userId: session.user.id,
        ipAddress: req.ip,
        userAgent: Array.isArray(agent) ? agent[0] : agent,
      },
      accessOf(req),
    );
  }

  /**
   * Upload a cover into this business's own folder; returns its URL for the
   * next settings save. Business-scoped (unlike `POST /uploads/images`) so a
   * saved cover proves which business it belongs to, and replacing it can
   * only ever delete this business's image.
   */
  @Post('cover')
  @HttpCode(HttpStatus.CREATED)
  // Each upload is a paid round trip to the image host: 10 a minute per client.
  @Throttle({ long: { ttl: 60000, limit: 10 } })
  @UseInterceptors(ImageFileInterceptor)
  @ApiConsumes('multipart/form-data')
  @ApiBody({ type: StorefrontCoverUploadDto })
  @ApiCreatedResponse({ type: UploadedImageResponseDto })
  @ApiPayloadTooLargeResponse({ description: 'IMAGE_TOO_LARGE (over 5 MB)' })
  @ApiUnsupportedMediaTypeResponse({
    description: 'IMAGE_TYPE_NOT_ALLOWED (not JPEG, PNG or WebP)',
  })
  uploadCover(
    @Param('businessId') businessId: string,
    @UploadedFile() file: UploadedImageFile | undefined,
  ): Promise<UploadedImageResponseDto> {
    return this.storefront.uploadCover(businessId, file);
  }
}
