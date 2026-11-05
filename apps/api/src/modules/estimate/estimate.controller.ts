import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import {
  ApiCreatedResponse,
  ApiOkResponse,
  ApiProduces,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Session } from '@thallesp/nestjs-better-auth';
import type { Response } from 'express';
import {
  ActorThrottle,
  AllowAnonymous,
  BusinessRoles,
  RequireBusinessFeature,
  Sanitize,
  TOKEN_TRACKER_THROTTLE,
  UserSession,
} from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import {
  ConvertEstimateDto,
  CreateEstimateDto,
  EstimateConvertPreviewDto,
  EstimateConvertResponseDto,
  EstimateDeleteResponseDto,
  EstimateListQueryDto,
  EstimateListResponseDto,
  EstimatePriceResponseDto,
  EstimateResponseDto,
  EstimateSettingsResponseDto,
  EstimateShareResponseDto,
  EstimateStatusDto,
  PriceEstimateDto,
  PublicEstimateDto,
  UpdateEstimateDto,
  UpdateEstimateSettingsDto,
} from './dto/estimate.dto';
import { EstimateConvertService } from './estimate-convert.service';
import type { EstimateActor } from './estimate-present';
import { EstimateShareService } from './estimate-share.service';
import { EstimateService } from './estimate.service';

/** Spelled out: the capability generator reads these statically. */
const COUNTER = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
  USER_ROLES.STAFF,
] as const;

const MANAGERS = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
] as const;

/** The editor prices as it is edited (debounced), like the till's quote. */
const PRICE_THROTTLE = {
  scope: 'estimates-price',
  limits: { minute: { ttl: 60_000, limit: 120 } },
};

interface ReqLike {
  ip?: string;
  headers?: Record<string, string | string[] | undefined>;
  businessUser?: { role?: string | null };
}

const actorOf = (session: UserSession, req: ReqLike): EstimateActor => ({
  userId: session.user.id,
  name: session.user.name ?? null,
  role: req?.businessUser?.role ?? null,
  context: {
    ipAddress: req?.ip,
    userAgent: req?.headers?.['user-agent'] as string | undefined,
  },
});

/**
 * Estimates / quotations (RX-70, retail-erp-plan §6 M2b, §9 K4): Orders ›
 * Estimates. The counter roles read, price, write and move their estimates
 * on (STAFF only their own, and writing only when Settings › Estimates
 * allows it: the service checks); converting to an order, deleting and the
 * settings are MANAGER+. The accountant reads. Gated by the `estimates`
 * feature. Online only.
 */
@Controller('business/:businessId/estimates')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
@Sanitize()
@RequireBusinessFeature('estimates')
@BusinessRoles(...COUNTER, USER_ROLES.ACCOUNTANT)
export class EstimateController {
  constructor(
    private readonly estimates: EstimateService,
    private readonly converter: EstimateConvertService,
    private readonly sharing: EstimateShareService,
  ) {}

  @Get()
  @ApiOkResponse({ type: EstimateListResponseDto })
  list(
    @Param('businessId') businessId: string,
    @Query() query: EstimateListQueryDto,
    @Session() session: UserSession,
    @Req() req: ReqLike,
  ): Promise<EstimateListResponseDto> {
    return this.estimates.list(businessId, actorOf(session, req), query);
  }

  @Get('settings')
  @ApiOkResponse({ type: EstimateSettingsResponseDto })
  settings(
    @Param('businessId') businessId: string,
  ): Promise<EstimateSettingsResponseDto> {
    return this.estimates.getSettings(businessId);
  }

  @Put('settings')
  @BusinessRoles(...MANAGERS)
  @ApiOkResponse({ type: EstimateSettingsResponseDto })
  updateSettings(
    @Param('businessId') businessId: string,
    @Body() dto: UpdateEstimateSettingsDto,
    @Session() session: UserSession,
    @Req() req: ReqLike,
  ): Promise<EstimateSettingsResponseDto> {
    return this.estimates.updateSettings(
      businessId,
      dto,
      actorOf(session, req),
    );
  }

  /** The editor's live pricing (the till's engine; nothing saved). */
  @Post('price')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(...COUNTER)
  @ActorThrottle(PRICE_THROTTLE)
  @ApiOkResponse({ type: EstimatePriceResponseDto })
  price(
    @Param('businessId') businessId: string,
    @Body() dto: PriceEstimateDto,
    @Session() session: UserSession,
    @Req() req: ReqLike,
  ): Promise<EstimatePriceResponseDto> {
    return this.estimates.price(businessId, actorOf(session, req), dto);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @BusinessRoles(...COUNTER)
  @ApiCreatedResponse({ type: EstimateResponseDto })
  async create(
    @Param('businessId') businessId: string,
    @Body() dto: CreateEstimateDto,
    @Session() session: UserSession,
    @Req() req: ReqLike,
  ): Promise<EstimateResponseDto> {
    return {
      estimate: await this.estimates.create(
        businessId,
        actorOf(session, req),
        dto,
      ),
    };
  }

  @Get(':estimateId')
  @ApiOkResponse({ type: EstimateResponseDto })
  async get(
    @Param('businessId') businessId: string,
    @Param('estimateId', ParseUUIDPipe) estimateId: string,
    @Session() session: UserSession,
    @Req() req: ReqLike,
  ): Promise<EstimateResponseDto> {
    return {
      estimate: await this.estimates.get(
        businessId,
        actorOf(session, req),
        estimateId,
      ),
    };
  }

  @Patch(':estimateId')
  @BusinessRoles(...COUNTER)
  @ApiOkResponse({ type: EstimateResponseDto })
  async update(
    @Param('businessId') businessId: string,
    @Param('estimateId', ParseUUIDPipe) estimateId: string,
    @Body() dto: UpdateEstimateDto,
    @Session() session: UserSession,
    @Req() req: ReqLike,
  ): Promise<EstimateResponseDto> {
    return {
      estimate: await this.estimates.update(
        businessId,
        actorOf(session, req),
        estimateId,
        dto,
      ),
    };
  }

  /** Mark it sent, accepted or declined. */
  @Post(':estimateId/status')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(...COUNTER)
  @ApiOkResponse({ type: EstimateResponseDto })
  async status(
    @Param('businessId') businessId: string,
    @Param('estimateId', ParseUUIDPipe) estimateId: string,
    @Body() dto: EstimateStatusDto,
    @Session() session: UserSession,
    @Req() req: ReqLike,
  ): Promise<EstimateResponseDto> {
    return {
      estimate: await this.estimates.setStatus(
        businessId,
        actorOf(session, req),
        estimateId,
        dto.status,
      ),
    };
  }

  /** A new public link (the old one stops working) and the share text. */
  @Post(':estimateId/share')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(...COUNTER)
  @ApiOkResponse({ type: EstimateShareResponseDto })
  share(
    @Param('businessId') businessId: string,
    @Param('estimateId', ParseUUIDPipe) estimateId: string,
    @Session() session: UserSession,
    @Req() req: ReqLike,
  ): Promise<EstimateShareResponseDto> {
    return this.sharing.share(businessId, actorOf(session, req), estimateId);
  }

  @Get(':estimateId/pdf')
  @ApiProduces('application/pdf')
  @ApiOkResponse({
    content: {
      'application/pdf': { schema: { type: 'string', format: 'binary' } },
    },
  })
  async pdf(
    @Param('businessId') businessId: string,
    @Param('estimateId', ParseUUIDPipe) estimateId: string,
    @Session() session: UserSession,
    @Req() req: ReqLike,
    @Res() res: Response,
  ): Promise<void> {
    const { buffer, filename } = await this.sharing.pdfOf(
      businessId,
      actorOf(session, req),
      estimateId,
    );
    res.set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Cache-Control': 'private, no-store',
    });
    res.send(buffer);
  }

  /** Each line then and now, before converting. */
  @Post(':estimateId/convert/preview')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(...MANAGERS)
  @ApiOkResponse({ type: EstimateConvertPreviewDto })
  convertPreview(
    @Param('businessId') businessId: string,
    @Param('estimateId', ParseUUIDPipe) estimateId: string,
    @Session() session: UserSession,
    @Req() req: ReqLike,
  ): Promise<EstimateConvertPreviewDto> {
    return this.converter.preview(
      businessId,
      actorOf(session, req),
      estimateId,
    );
  }

  @Post(':estimateId/convert')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(...MANAGERS)
  @ApiOkResponse({ type: EstimateConvertResponseDto })
  convert(
    @Param('businessId') businessId: string,
    @Param('estimateId', ParseUUIDPipe) estimateId: string,
    @Body() dto: ConvertEstimateDto,
    @Session() session: UserSession,
    @Req() req: ReqLike,
  ): Promise<EstimateConvertResponseDto> {
    return this.converter.convert(
      businessId,
      actorOf(session, req),
      estimateId,
      dto,
    );
  }

  @Delete(':estimateId')
  @BusinessRoles(...MANAGERS)
  @ApiOkResponse({ type: EstimateDeleteResponseDto })
  remove(
    @Param('businessId') businessId: string,
    @Param('estimateId', ParseUUIDPipe) estimateId: string,
    @Session() session: UserSession,
    @Req() req: ReqLike,
  ): Promise<EstimateDeleteResponseDto> {
    return this.estimates.remove(businessId, actorOf(session, req), estimateId);
  }
}

/**
 * The estimate behind its public link (`/e/<token>`, RX-70): no session,
 * only the bearer token (its SHA-256 is looked up). Throttled per IP;
 * every miss is the same 404. Under `public/` so the guest host's proxy
 * forwards it.
 */
@Controller('public')
@AllowAnonymous()
export class EstimatePublicController {
  constructor(private readonly sharing: EstimateShareService) {}

  @Get('estimate/:token')
  @Throttle(TOKEN_TRACKER_THROTTLE)
  @ApiOkResponse({ type: PublicEstimateDto })
  estimate(@Param('token') token: string): Promise<PublicEstimateDto> {
    return this.sharing.publicView(token.slice(0, 64));
  }
}
