import {
  Body,
  Controller,
  Delete,
  Param,
  ParseEnumPipe,
  Put,
  Req,
  UseInterceptors,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { ApiOkResponse } from '@nestjs/swagger';
import type { Request } from 'express';
import { Session } from '@thallesp/nestjs-better-auth';
// Direct paths, not the `src/lib/common` barrel: it reaches back into the
// catalog module (recipe service), so the barrel is half-loaded here.
import { BusinessRoles } from 'src/lib/common/decorators/business-roles.decorator';
import { CurrentBusinessUser } from 'src/lib/common/decorators/business-user.decorator';
import { RequireBusinessFeature } from 'src/lib/common/decorators/require-business-feature.decorator';
import { Sanitize } from 'src/lib/common/decorators/sanitize.decorator';
import type { UserSession } from 'src/lib/common/types/user-session.type';
import { LegacyBusinessIdInterceptor } from 'src/lib/common/interceptors/legacy-business-id.interceptor';
import type { RequestBusinessUser } from 'src/lib/common/types/business-user.type';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import {
  CatalogOverrideService,
  OVERRIDE_KINDS,
  type OverrideKind,
} from './catalog-override.service';
import { CatalogOverrideResponseDto, SetCatalogOverrideDto } from './dto';

/** `item` | `option` (variants are CAT-9). */
const kindPipe = new ParseEnumPipe(
  Object.fromEntries(OVERRIDE_KINDS.map((k) => [k, k])),
);

/**
 * CAT-8a: an outlet's overrides of its brand catalog's items and options
 * (foundations plan §3.2). MANAGER+ at the outlet; the target must be a brand
 * item/option in this outlet's read scope (an own item is edited directly);
 * the brand's policy is enforced server-side (`CATALOG_OVERRIDE_LOCKED`,
 * `CATALOG_PRICE_OUT_OF_BAND`). Availability is always the outlet's.
 */
@Controller('business/:businessId/catalog/overrides')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
@Sanitize()
@UseInterceptors(LegacyBusinessIdInterceptor)
export class CatalogOverrideController {
  constructor(private readonly overrides: CatalogOverrideService) {}

  private static ctx(req: Request) {
    return { ipAddress: req.ip, userAgent: req.headers['user-agent'] };
  }

  @Put(':kind/:targetId')
  @RequireBusinessFeature('menu', 'services')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  @ApiOkResponse({ type: CatalogOverrideResponseDto })
  async set(
    @Param('businessId') businessId: string,
    @Param('kind', kindPipe) kind: OverrideKind,
    @Param('targetId') targetId: string,
    @Body() dto: SetCatalogOverrideDto,
    @CurrentBusinessUser() member: RequestBusinessUser,
    @Session() session: UserSession,
    @Req() req: Request,
  ): Promise<CatalogOverrideResponseDto> {
    const { revision } = await this.overrides.set(
      businessId,
      kind,
      targetId,
      dto,
      member,
      session.user.id,
      CatalogOverrideController.ctx(req),
    );
    return { message: 'Override saved', revision };
  }

  @Delete(':kind/:targetId')
  @RequireBusinessFeature('menu', 'services')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  @ApiOkResponse({ type: CatalogOverrideResponseDto })
  async remove(
    @Param('businessId') businessId: string,
    @Param('kind', kindPipe) kind: OverrideKind,
    @Param('targetId') targetId: string,
    @CurrentBusinessUser() member: RequestBusinessUser,
    @Session() session: UserSession,
    @Req() req: Request,
  ): Promise<CatalogOverrideResponseDto> {
    const { revision } = await this.overrides.remove(
      businessId,
      kind,
      targetId,
      member,
      session.user.id,
      CatalogOverrideController.ctx(req),
    );
    return {
      message: revision === null ? 'No override to remove' : 'Override removed',
      revision,
    };
  }
}
