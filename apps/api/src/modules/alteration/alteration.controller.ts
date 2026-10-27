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
  Query,
  Req,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse } from '@nestjs/swagger';
import { Session } from '@thallesp/nestjs-better-auth';
import {
  BusinessRoles,
  RequireBusinessFeature,
  Sanitize,
  UserSession,
} from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { AlterationService, type AlterationActor } from './alteration.service';
import {
  AlterationListQueryDto,
  AlterationListResponseDto,
  AlterationResponseDto,
  AlterationCancelResponseDto,
  CancelAlterationDto,
  CollectAlterationDto,
  CreateAlterationDto,
  MoveAlterationDto,
  UpdateAlterationDto,
} from './dto/alteration.dto';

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

interface ReqLike {
  ip?: string;
  headers?: Record<string, string | string[] | undefined>;
  businessUser?: { role?: string | null };
}

const actorOf = (session: UserSession, req: ReqLike): AlterationActor => ({
  userId: session.user.id,
  name: session.user.name ?? null,
  role: req?.businessUser?.role ?? null,
  context: {
    ipAddress: req?.ip,
    userAgent: req?.headers?.['user-agent'] as string | undefined,
  },
});

/**
 * Alteration tickets (RX-49, retail-erp-plan §6 M2 lane T): Operations ›
 * Alterations (the board), the till's and the order's "Add alteration".
 *
 * STAFF take garments in, move them on the board and hand them back
 * (create, update, move, collect); cancelling is MANAGER+. The accountant
 * reads. Gated by the `alterations` feature (GROWTH). Online only: the
 * offline transport refuses writes and `alteration.create` is an
 * offline-refused command kind.
 */
@Controller('business/:businessId/alterations')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
@Sanitize()
@RequireBusinessFeature('alterations')
@BusinessRoles(...COUNTER, USER_ROLES.ACCOUNTANT)
export class AlterationController {
  constructor(private readonly service: AlterationService) {}

  /** The board (open tickets + recent collections), or an order's / customer's tickets. */
  @Get()
  @ApiOkResponse({ type: AlterationListResponseDto })
  async list(
    @Param('businessId') businessId: string,
    @Query() query: AlterationListQueryDto,
  ): Promise<AlterationListResponseDto> {
    return this.service.list(businessId, query);
  }

  /** One ticket with its measurements and notes (opened). */
  @Get(':ticketId')
  @ApiOkResponse({ type: AlterationResponseDto })
  async get(
    @Param('businessId') businessId: string,
    @Param('ticketId', ParseUUIDPipe) ticketId: string,
    @Req() req: ReqLike,
  ): Promise<AlterationResponseDto> {
    // The accountant sees status and charge, never the body measurements.
    const detail = req?.businessUser?.role !== USER_ROLES.ACCOUNTANT;
    return { ticket: await this.service.get(businessId, ticketId, { detail }) };
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @BusinessRoles(...COUNTER)
  @ApiCreatedResponse({ type: AlterationResponseDto })
  async create(
    @Param('businessId') businessId: string,
    @Body() dto: CreateAlterationDto,
    @Session() session: UserSession,
    @Req() req: ReqLike,
  ): Promise<AlterationResponseDto> {
    return {
      ticket: await this.service.create(businessId, actorOf(session, req), dto),
    };
  }

  @Patch(':ticketId')
  @BusinessRoles(...COUNTER)
  @ApiOkResponse({ type: AlterationResponseDto })
  async update(
    @Param('businessId') businessId: string,
    @Param('ticketId', ParseUUIDPipe) ticketId: string,
    @Body() dto: UpdateAlterationDto,
    @Session() session: UserSession,
    @Req() req: ReqLike,
  ): Promise<AlterationResponseDto> {
    return {
      ticket: await this.service.update(
        businessId,
        actorOf(session, req),
        ticketId,
        dto,
      ),
    };
  }

  @Post(':ticketId/move')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(...COUNTER)
  @ApiOkResponse({ type: AlterationResponseDto })
  async move(
    @Param('businessId') businessId: string,
    @Param('ticketId', ParseUUIDPipe) ticketId: string,
    @Body() dto: MoveAlterationDto,
    @Session() session: UserSession,
    @Req() req: ReqLike,
  ): Promise<AlterationResponseDto> {
    return {
      ticket: await this.service.move(
        businessId,
        actorOf(session, req),
        ticketId,
        dto.to,
      ),
    };
  }

  @Post(':ticketId/collect')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(...COUNTER)
  @ApiOkResponse({ type: AlterationResponseDto })
  async collect(
    @Param('businessId') businessId: string,
    @Param('ticketId', ParseUUIDPipe) ticketId: string,
    @Body() dto: CollectAlterationDto,
    @Session() session: UserSession,
    @Req() req: ReqLike,
  ): Promise<AlterationResponseDto> {
    return {
      ticket: await this.service.collect(
        businessId,
        actorOf(session, req),
        ticketId,
        { waiveCharge: dto?.waiveCharge === true },
      ),
    };
  }

  @Post(':ticketId/cancel')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(...MANAGERS)
  @ApiOkResponse({ type: AlterationCancelResponseDto })
  async cancel(
    @Param('businessId') businessId: string,
    @Param('ticketId', ParseUUIDPipe) ticketId: string,
    @Body() dto: CancelAlterationDto,
    @Session() session: UserSession,
    @Req() req: ReqLike,
  ): Promise<AlterationCancelResponseDto> {
    return this.service.cancel(
      businessId,
      actorOf(session, req),
      ticketId,
      dto.reason,
    );
  }
}
