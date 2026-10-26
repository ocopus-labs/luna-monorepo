import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
  Query,
  Req,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { ApiOkResponse, ApiOperation } from '@nestjs/swagger';
import { Session } from '@thallesp/nestjs-better-auth';
import {
  BusinessRoles,
  RequireBusinessFeature,
  Sanitize,
  UserSession,
} from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import type { InventoryActor } from 'src/modules/inventory';
import { ReplenishmentService } from './replenishment.service';
import {
  CreateReplenishmentDraftsDto,
  HqReplenishmentQueryDto,
  HqReplenishmentResponseDto,
  HqStockHealthResponseDto,
  ReplenishmentDraftsResponseDto,
  ReplenishmentRulesResponseDto,
  ReplenishmentSourcesResponseDto,
  ReplenishmentSuggestionsQueryDto,
  ReplenishmentSuggestionsResponseDto,
  UpsertReplenishmentRulesDto,
} from './dto';

/** MANAGER and above set reorder rules and confirm suggestions into drafts. */
export const REPLENISH_MANAGERS = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.MANAGER,
] as const;

interface ActorRequest {
  ip?: string;
  headers?: Record<string, string | string[] | undefined>;
  businessUser?: { role?: string | null };
}

const actorOf = (session: UserSession, req: ActorRequest): InventoryActor => ({
  userId: session.user.id,
  name: session.user.name || 'Unknown',
  role: req?.businessUser?.role,
  context: {
    ipAddress: req?.ip,
    userAgent: req?.headers?.['user-agent'] as string | undefined,
  },
});

/**
 * RX-47 replenishment at one outlet: reorder rules (min/max or velocity,
 * supplier or warehouse source), the suggestions they produce, and "create
 * drafts" (transfer requests + draft POs, nothing sent). Pro
 * `inventory-automation`; warehouse sources also need `stock-transfers`
 * (checked by the service). Quantities only: no cost or value.
 */
@Controller('business/:businessId/replenishment')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
@Sanitize()
@RequireBusinessFeature('inventory-automation')
export class ReplenishmentController {
  constructor(private readonly replenishment: ReplenishmentService) {}

  @Get('suggestions')
  @ApiOkResponse({ type: ReplenishmentSuggestionsResponseDto })
  @BusinessRoles(...REPLENISH_MANAGERS)
  async suggestions(
    @Param('businessId') businessId: string,
    @Query() query: ReplenishmentSuggestionsQueryDto,
  ): Promise<ReplenishmentSuggestionsResponseDto> {
    return {
      suggestions: await this.replenishment.suggestions(businessId, {
        all: query.all,
      }),
    };
  }

  @Get('rules')
  @ApiOkResponse({ type: ReplenishmentRulesResponseDto })
  @BusinessRoles(...REPLENISH_MANAGERS)
  async rules(
    @Param('businessId') businessId: string,
  ): Promise<ReplenishmentRulesResponseDto> {
    return { rules: await this.replenishment.listRules(businessId) };
  }

  @Put('rules')
  @ApiOkResponse({ type: ReplenishmentRulesResponseDto })
  @BusinessRoles(...REPLENISH_MANAGERS)
  async upsertRules(
    @Param('businessId') businessId: string,
    @Body() dto: UpsertReplenishmentRulesDto,
    @Session() session: UserSession,
    @Req() req: ActorRequest,
  ): Promise<ReplenishmentRulesResponseDto> {
    return {
      rules: await this.replenishment.upsertRules(
        businessId,
        dto,
        actorOf(session, req),
      ),
    };
  }

  @Delete('rules/:inventoryItemId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @BusinessRoles(...REPLENISH_MANAGERS)
  async deleteRule(
    @Param('businessId') businessId: string,
    @Param('inventoryItemId') inventoryItemId: string,
    @Session() session: UserSession,
    @Req() req: ActorRequest,
  ): Promise<void> {
    await this.replenishment.deleteRule(
      businessId,
      inventoryItemId,
      actorOf(session, req),
    );
  }

  /** Warehouses a rule may name (server-picked; empty without transfers). */
  @Get('sources')
  @ApiOkResponse({ type: ReplenishmentSourcesResponseDto })
  @BusinessRoles(...REPLENISH_MANAGERS)
  sources(
    @Param('businessId') businessId: string,
  ): Promise<ReplenishmentSourcesResponseDto> {
    return this.replenishment.sources(businessId);
  }

  @Post('drafts')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: ReplenishmentDraftsResponseDto })
  @BusinessRoles(...REPLENISH_MANAGERS)
  drafts(
    @Param('businessId') businessId: string,
    @Body() dto: CreateReplenishmentDraftsDto,
    @Session() session: UserSession,
    @Req() req: ActorRequest,
  ): Promise<ReplenishmentDraftsResponseDto> {
    return this.replenishment.createDrafts(
      businessId,
      dto,
      actorOf(session, req),
    );
  }
}

/**
 * RX-47 HQ: suggestions across the caller's `hqScope` (covered outlets
 * only), quantities only. Read-only: drafts are confirmed at each outlet.
 */
@Controller('franchise')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
@Sanitize()
export class HqReplenishmentController {
  constructor(private readonly replenishment: ReplenishmentService) {}

  @Get(':id/hq/replenishment')
  @ApiOperation({
    summary: 'HQ replenishment: what each covered outlet needs, and from where',
  })
  @ApiOkResponse({ type: HqReplenishmentResponseDto })
  async hq(
    @Param('id') id: string,
    @Session() session: UserSession,
    @Query() query: HqReplenishmentQueryDto,
  ): Promise<HqReplenishmentResponseDto> {
    return {
      replenishment: await this.replenishment.hqSuggestions(
        id,
        session.user.id,
        query,
      ),
    };
  }

  @Get(':id/hq/stock-health')
  @ApiOperation({
    summary:
      'HQ stock health (RX-43): out of stock, low and over the reorder levels, inbound transfers per covered outlet',
  })
  @ApiOkResponse({ type: HqStockHealthResponseDto })
  async stockHealth(
    @Param('id') id: string,
    @Session() session: UserSession,
    @Query() query: HqReplenishmentQueryDto,
  ): Promise<HqStockHealthResponseDto> {
    return {
      stockHealth: await this.replenishment.hqStockHealth(
        id,
        session.user.id,
        query,
      ),
    };
  }
}
