import {
  Body,
  Controller,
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
  UseGuards,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Roles, Session } from '@thallesp/nestjs-better-auth';
import type { Request } from 'express';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import {
  AllowAnonymous,
  BusinessRoles,
  Sanitize,
  UserSession,
} from 'src/lib/common';
import { truncateIp } from 'src/lib/privacy';
import { AdminTwoFactorGuard } from 'src/modules/admin';
import {
  CreateLoggedPrivacyRequestDto,
  BusinessPrivacyRequestListQueryDto,
  CreatePrivacyRequestDto,
  LegalHoldResponseDto,
  PrivacyRequestListDto,
  PrivacyRequestListQueryDto,
  PrivacyRequestResponseDto,
  PrivacyRequestSubmittedDto,
  PrivacyRequestVerifiedDto,
  SetLegalHoldDto,
  UpdatePrivacyRequestDto,
  VerifyPrivacyRequestDto,
} from './dto/privacy-request.dto';
import { PrivacyIntakeService } from './privacy-intake.service';
import {
  PrivacyRequestService,
  type PrivacyActor,
} from './privacy-request.service';

function actorOf(session: UserSession, req: Request): PrivacyActor {
  const ua = req.headers['user-agent'];
  return {
    userId: session.user.id,
    sessionId: session.session?.id ?? null,
    ipAddress: truncateIp(req.ip ?? null),
    userAgent: typeof ua === 'string' ? ua : (ua?.[0] ?? null),
  };
}

/**
 * The public privacy request form (compliance PR-4). No account: the email
 * is verified with a one-time code, and only then does the request reach
 * anyone. Tight per-IP limits on top of the per-address cap in the service.
 */
@Controller('privacy/requests')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
@Sanitize()
export class PublicPrivacyRequestController {
  constructor(private readonly intake: PrivacyIntakeService) {}

  @Post()
  @AllowAnonymous()
  @HttpCode(HttpStatus.ACCEPTED)
  @Throttle({
    short: { ttl: 10_000, limit: 2 },
    medium: { ttl: 3_600_000, limit: 10 },
  })
  @ApiOperation({
    summary: 'Send a privacy request; emails a code to confirm it',
  })
  @ApiAcceptedResponse({ type: PrivacyRequestSubmittedDto })
  submit(
    @Body() dto: CreatePrivacyRequestDto,
  ): Promise<PrivacyRequestSubmittedDto> {
    return this.intake.submit(dto);
  }

  @Post(':id/verify')
  @AllowAnonymous()
  @HttpCode(HttpStatus.OK)
  @Throttle({
    short: { ttl: 10_000, limit: 5 },
    medium: { ttl: 3_600_000, limit: 30 },
  })
  @ApiOperation({
    summary:
      'Confirm the emailed code; starts the clock and routes the request',
  })
  @ApiOkResponse({ type: PrivacyRequestVerifiedDto })
  verify(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: VerifyPrivacyRequestDto,
  ): Promise<PrivacyRequestVerifiedDto> {
    return this.intake.verify(id, dto.code);
  }
}

/**
 * Luna's queue of every data-subject request with its days remaining, and
 * the legal hold on a business. SUPER_ADMIN with two-step verification, like
 * the rest of `/admin`; every change is a platform audit row.
 */
@Controller('admin/privacy-requests')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
@Roles([USER_ROLES.SUPER_ADMIN])
@UseGuards(AdminTwoFactorGuard)
@Sanitize()
export class AdminPrivacyRequestController {
  constructor(private readonly requests: PrivacyRequestService) {}

  @Get()
  @ApiOperation({
    summary: 'Privacy requests, newest first, with their deadlines',
  })
  @ApiOkResponse({ type: PrivacyRequestListDto })
  list(@Query() q: PrivacyRequestListQueryDto): Promise<PrivacyRequestListDto> {
    return this.requests.list(q, null);
  }

  @Get(':id')
  @ApiOkResponse({ type: PrivacyRequestResponseDto })
  async get(
    @Param('id', ParseUUIDPipe) id: string,
    @Session() session: UserSession,
    @Req() req: Request,
  ): Promise<PrivacyRequestResponseDto> {
    return {
      request: await this.requests.get(id, null, actorOf(session, req)),
    };
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Log a request that arrived by email, phone or in person',
  })
  @ApiCreatedResponse({ type: PrivacyRequestResponseDto })
  async create(
    @Body() dto: CreateLoggedPrivacyRequestDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ): Promise<PrivacyRequestResponseDto> {
    return {
      request: await this.requests.logRequest(dto, actorOf(session, req)),
    };
  }

  @Patch(':id')
  @ApiOkResponse({ type: PrivacyRequestResponseDto })
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdatePrivacyRequestDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ): Promise<PrivacyRequestResponseDto> {
    return {
      request: await this.requests.update(id, dto, null, actorOf(session, req)),
    };
  }
}

/**
 * `PUT /admin/businesses/:id/legal-hold` (compliance PR-3 deferred, PR-4).
 * The param is `:id`, like every admin business route: a `:businessId`
 * param would make `BusinessAccessGuard` demand membership (and refuse a
 * suspended or closing business, the case a hold exists for).
 */
@Controller('admin/businesses')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
@Roles([USER_ROLES.SUPER_ADMIN])
@UseGuards(AdminTwoFactorGuard)
@Sanitize()
export class AdminLegalHoldController {
  constructor(private readonly requests: PrivacyRequestService) {}

  @Put(':id/legal-hold')
  @Throttle({ medium: { ttl: 60_000, limit: 10 } })
  @ApiOperation({
    summary:
      'Set or clear a legal hold: no audit purge or offboarding until it ends',
  })
  @ApiOkResponse({ type: LegalHoldResponseDto })
  setLegalHold(
    @Param('id') businessId: string,
    @Body() dto: SetLegalHoldDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ): Promise<LegalHoldResponseDto> {
    return this.requests.setLegalHold(businessId, dto, actorOf(session, req));
  }
}

/**
 * A restaurant's queue of its guests' privacy requests (it is the data
 * fiduciary for them). Owners and managers, who answer them with the
 * customer export and erase; scoped to the business in every query.
 */
@Controller('business/:businessId/privacy-requests')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
@BusinessRoles(
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
)
@Sanitize()
export class BusinessPrivacyRequestController {
  constructor(private readonly requests: PrivacyRequestService) {}

  @Get()
  @ApiOkResponse({ type: PrivacyRequestListDto })
  list(
    @Param('businessId') businessId: string,
    @Query() q: BusinessPrivacyRequestListQueryDto,
  ): Promise<PrivacyRequestListDto> {
    return this.requests.list(q, { restaurantId: businessId });
  }

  @Get(':id')
  @ApiOkResponse({ type: PrivacyRequestResponseDto })
  async get(
    @Param('businessId') businessId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Session() session: UserSession,
    @Req() req: Request,
  ): Promise<PrivacyRequestResponseDto> {
    return {
      request: await this.requests.get(
        id,
        { restaurantId: businessId },
        actorOf(session, req),
      ),
    };
  }

  @Patch(':id')
  @ApiOkResponse({ type: PrivacyRequestResponseDto })
  async update(
    @Param('businessId') businessId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdatePrivacyRequestDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ): Promise<PrivacyRequestResponseDto> {
    return {
      request: await this.requests.update(
        id,
        dto,
        { restaurantId: businessId },
        actorOf(session, req),
      ),
    };
  }
}
