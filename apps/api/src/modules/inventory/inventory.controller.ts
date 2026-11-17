import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  PayloadTooLargeException,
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
import { Response } from 'express';
import { Session } from '@thallesp/nestjs-better-auth';
import {
  canSeeStockCost,
  INVENTORY_KINDS,
  type InventoryKind,
} from '@ocopus/domain';
import { InventoryService, type InventoryActor } from './inventory.service';
import type { InventoryRequest } from './inventory-request';
import { InventorySettingsService } from './inventory-settings.service';
import { RecipeService } from './recipe.service';
import { StockAvailabilityService } from './stock-availability.service';
import { loadInventoryFlags } from './inventory-flags';
import { PrismaService } from 'src/modules/prisma';
import {
  CatalogStockStatesResponseDto,
  CreateInventoryItemDto,
  InventoryItemListDto,
  InventoryMessageResponseDto,
  RecomputeAvailabilityResponseDto,
  ScanReceiveResponseDto,
  InventoryExpiringQueryDto,
  InventoryExportQueryDto,
  InventoryListQueryDto,
  StockMovementQueryDto,
  InventoryItemResponseDto,
  InventoryListResponseDto,
  InventoryMutationResponseDto,
  InventorySettingsResponseDto,
  InventoryStatsResponseDto,
  ScanReceiveDto,
  StockMovementDto,
  StockMovementListResponseDto,
  StockMovementResultDto,
  StockTransactionDto,
  UpdateInventoryItemDto,
  UpdateInventorySettingsDto,
  UsedInResponseDto,
} from './dto';
import {
  AllowClosingBusiness,
  BusinessRoles,
  clampPagination,
  generateCsv,
  RequireBusinessFeature,
  assertFeatureOpen,
  Sanitize,
  UserSession,
} from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { emitCatalogStockState } from 'src/lib/events/inventory.events';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { businessFinanceContext } from 'src/lib/common/utils/finance-range.util';
import { formatDateOnlyInTz } from 'src/lib/common/utils/date.util';
import { dec, unitFactor } from 'src/lib/inventory';

/** Rows one CSV export may hold (BE-INV-28). */
const INVENTORY_EXPORT_MAX_ROWS = 10_000;

const MANAGERS = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.MANAGER,
] as const;

const roleOf = (req: InventoryRequest): string | undefined =>
  req?.businessUser?.role;

const stateOf = (req: InventoryRequest) => req?.businessUser?.business;

const actorOf = (
  session: UserSession,
  req: InventoryRequest,
): InventoryActor => ({
  userId: session.user.id,
  name: session.user.name || 'Unknown',
  role: roleOf(req),
  context: { ipAddress: req?.ip, userAgent: req?.headers?.['user-agent'] },
});

/**
 * Stock items, movements, settings (inventory-brief §3, §5.1). Every read is
 * uncached (BE-INV-11: a movement must show on the next read). Cost and
 * value fields are left out of every response for STAFF (D19).
 *
 * Pricing v4: gated on `simple-stock` (STARTER; FREE for retail), which
 * `inventory` covers, so every business with inventory on keeps it. Recipes,
 * counts, production and purchase orders stay on `inventory` (GROWTH).
 */
@Controller('business/:businessId/inventory')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
@Sanitize()
@RequireBusinessFeature('simple-stock')
export class InventoryController {
  constructor(
    private readonly inventoryService: InventoryService,
    private readonly settingsService: InventorySettingsService,
    private readonly recipeService: RecipeService,
    private readonly availability: StockAvailabilityService,
    private readonly prisma: PrismaService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  @Post()
  @ApiCreatedResponse({ type: InventoryMutationResponseDto })
  @BusinessRoles(...MANAGERS)
  async create(
    @Param('businessId') businessId: string,
    @Body() dto: CreateInventoryItemDto,
    @Session() session: UserSession,
    @Req() req: InventoryRequest,
  ) {
    const item = await this.inventoryService.create(
      businessId,
      dto,
      actorOf(session, req),
    );
    return { message: 'Inventory item created successfully', item };
  }

  @Get()
  @ApiOkResponse({ type: InventoryListResponseDto })
  async findAll(
    @Param('businessId') businessId: string,
    @Req() req: InventoryRequest,
    @Query() query: InventoryListQueryDto,
  ) {
    const { category, status, kind, q, active, lowStock } = query;
    const pagination = clampPagination(query.limit, query.offset);
    return this.inventoryService.findAll(
      businessId,
      {
        category,
        status,
        kind: (INVENTORY_KINDS as readonly string[]).includes(kind ?? '')
          ? (kind as InventoryKind)
          : undefined,
        q: q?.slice(0, 100),
        isActive: active !== undefined ? active === 'true' : true,
        lowStock: lowStock === 'true',
        limit: pagination.limit,
        offset: pagination.offset,
      },
      canSeeStockCost(roleOf(req)),
    );
  }

  /**
   * CSV of the stock list (BE-INV-28): MGR+ and ACCOUNTANT. On hand in the
   * base unit and in the display unit; value from the server (on hand ×
   * average, half-up to the paisa). More rows than the cap is a 413
   * `EXPORT_TOO_LARGE` (narrow by category or status), never a silent cut.
   */
  @Get('export')
  @AllowClosingBusiness()
  @ApiProduces('text/csv')
  @ApiOkResponse({ schema: { type: 'string' }, description: 'CSV' })
  @BusinessRoles(...MANAGERS, USER_ROLES.ACCOUNTANT)
  async exportInventory(
    @Param('businessId') businessId: string,
    @Res() res: Response,
    @Query() query: InventoryExportQueryDto,
    @Session() session: UserSession,
    @Req() req: InventoryRequest,
  ) {
    const { timeZone } = await businessFinanceContext(this.prisma, businessId);
    const { category, status, q } = query;
    const kind = query.kind as InventoryKind | undefined;
    const { items, total } = await this.inventoryService.findAll(
      businessId,
      {
        category,
        status,
        kind,
        q,
        isActive: true,
        limit: INVENTORY_EXPORT_MAX_ROWS + 1,
        offset: 0,
      },
      true,
    );
    if (total > INVENTORY_EXPORT_MAX_ROWS) {
      throw new PayloadTooLargeException({
        code: 'EXPORT_TOO_LARGE',
        message: `That's ${total} items, more than the ${INVENTORY_EXPORT_MAX_ROWS} one export holds. Export by category or status.`,
        details: { limit: INVENTORY_EXPORT_MAX_ROWS, rows: total },
      });
    }
    const headers = [
      'SKU',
      'Name',
      'Category',
      'Kind',
      'On hand',
      'Base unit',
      'On hand (display unit)',
      'Display unit',
      'Par',
      'Avg cost per base unit',
      'Value',
      'Status',
    ];
    const rows = items.map((item) => {
      const factor = unitFactor(
        item.displayUnit,
        item.baseUnit,
        item.units.map((u) => ({ name: u.name, factorBase: u.factorBase })),
      );
      return [
        item.sku,
        item.name,
        item.category,
        item.kind,
        item.stockBase,
        item.baseUnit,
        factor
          ? dec(item.stockBase).div(factor).toDecimalPlaces(3).toFixed(3)
          : '',
        item.displayUnit,
        item.parBase,
        item.avgCostBase ?? '',
        item.value ?? '',
        item.status,
      ];
    });
    const csv = generateCsv(headers, rows);
    await this.prisma.auditLog.create({
      data: {
        businessId,
        userId: session.user.id,
        action: 'inventory.export',
        resource: 'inventory_export',
        details: {
          rows: rows.length,
          category: category ?? null,
          status: status ?? null,
        } as object,
        ipAddress: req?.ip,
        userAgent: req?.headers?.['user-agent'],
      },
    });
    res.set({
      'Content-Type': 'text/csv',
      // The business's own date, not UTC's (BE-INV-23).
      'Content-Disposition': `attachment; filename="inventory-${formatDateOnlyInTz(new Date(), timeZone)}.csv"`,
    });
    return res.send(csv);
  }

  @Get('stats')
  @ApiOkResponse({ type: InventoryStatsResponseDto })
  async getStats(
    @Param('businessId') businessId: string,
    @Req() req: InventoryRequest,
  ) {
    const stats = await this.inventoryService.getInventoryStats(
      businessId,
      canSeeStockCost(roleOf(req)),
    );
    return { stats };
  }

  @Get('low-stock')
  @ApiOkResponse({ type: InventoryItemListDto })
  async getLowStock(
    @Param('businessId') businessId: string,
    @Req() req: InventoryRequest,
  ) {
    const items = await this.inventoryService.getLowStockItems(
      businessId,
      canSeeStockCost(roleOf(req)),
    );
    return { items };
  }

  @Get('expiring')
  @ApiOkResponse({ type: InventoryItemListDto })
  async getExpiring(
    @Param('businessId') businessId: string,
    @Req() req: InventoryRequest,
    @Query() query: InventoryExpiringQueryDto,
  ) {
    // The DTO refuses anything but 1–90 (400, BE-INV-23).
    const n = query.days ? Number(query.days) : 7;
    const items = await this.inventoryService.getExpiringItems(
      businessId,
      n,
      canSeeStockCost(roleOf(req)),
    );
    return { items };
  }

  /** Stock-derived dish/option states for POS and menus (no costs). */
  @Get('stock-states')
  @ApiOkResponse({ type: CatalogStockStatesResponseDto })
  async getStockStates(@Param('businessId') businessId: string) {
    const states = await this.availability.statesFor(businessId);
    return {
      states: [...states.entries()].map(([key, s]) => {
        const [menuItemId, optionId] = key.split('\u0000');
        return { menuItemId, optionId, state: s.state, portions: s.portions };
      }),
    };
  }

  /** Restate every dish from current stock (brief §6.10.5). */
  @Post('recompute-availability')
  @ApiCreatedResponse({ type: RecomputeAvailabilityResponseDto })
  @BusinessRoles(...MANAGERS)
  async recomputeAvailability(@Param('businessId') businessId: string) {
    const flags = await loadInventoryFlags(this.prisma, businessId);
    const changes = await this.prisma.$transaction((tx) =>
      this.availability.recompute(
        tx,
        businessId,
        { all: true },
        flags.settings.lowPortionThreshold,
      ),
    );
    emitCatalogStockState(this.eventEmitter, businessId, changes);
    return { changed: changes.length };
  }

  @Get('settings')
  @ApiOkResponse({ type: InventorySettingsResponseDto })
  async getSettings(@Param('businessId') businessId: string) {
    return this.settingsService.get(businessId);
  }

  @Put('settings')
  @ApiOkResponse({ type: InventorySettingsResponseDto })
  @BusinessRoles(...MANAGERS)
  async updateSettings(
    @Param('businessId') businessId: string,
    @Body() dto: UpdateInventorySettingsDto,
    @Session() session: UserSession,
    @Req() req: InventoryRequest,
  ) {
    return this.settingsService.update(businessId, dto, session.user.id, {
      ipAddress: req?.ip,
      userAgent: req?.headers?.['user-agent'],
      role: roleOf(req) ?? null,
    });
  }

  @Get('lookup')
  @ApiOkResponse({ type: InventoryItemResponseDto })
  async lookupByBarcode(
    @Param('businessId') businessId: string,
    @Req() req: InventoryRequest,
    @Query('barcode') barcode?: string,
  ) {
    if (!barcode)
      throw new NotFoundException('Barcode query parameter is required');
    const row = await this.inventoryService.findByBarcode(businessId, barcode);
    if (!row)
      throw new NotFoundException(
        `No inventory item found for barcode: ${barcode}`,
      );
    return {
      item: this.inventoryService.toDto(row, {
        canSeeCost: canSeeStockCost(roleOf(req)),
      }),
    };
  }

  // Pricing v4: receiving by scan is full inventory (Growth), not simple stock.
  @Post('scan-receive')
  @RequireBusinessFeature('inventory')
  @ApiCreatedResponse({ type: ScanReceiveResponseDto })
  @BusinessRoles(...MANAGERS, USER_ROLES.STAFF)
  async scanReceive(
    @Param('businessId') businessId: string,
    @Body() dto: ScanReceiveDto,
    @Session() session: UserSession,
    @Req() req: InventoryRequest,
  ) {
    const result = await this.inventoryService.scanReceive(
      businessId,
      dto,
      actorOf(session, req),
    );
    return {
      message: result.idempotentReplay
        ? 'Already received'
        : `Received ${result.received} item(s)${result.errors.length > 0 ? ` with ${result.errors.length} error(s)` : ''}`,
      ...result,
    };
  }

  @Get('sku/:sku')
  @ApiOkResponse({ type: InventoryItemResponseDto })
  async findBySku(
    @Param('businessId') businessId: string,
    @Param('sku') sku: string,
    @Req() req: InventoryRequest,
  ) {
    const row = await this.inventoryService.findBySku(businessId, sku);
    if (!row) throw new NotFoundException('Item not found');
    return {
      item: this.inventoryService.toDto(row, {
        canSeeCost: canSeeStockCost(roleOf(req)),
      }),
    };
  }

  @Get(':id')
  @ApiOkResponse({ type: InventoryItemResponseDto })
  async findById(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Req() req: InventoryRequest,
  ) {
    const item = await this.inventoryService.getItem(
      businessId,
      id,
      canSeeStockCost(roleOf(req)),
    );
    return { item };
  }

  @Patch(':id')
  @ApiOkResponse({ type: InventoryMutationResponseDto })
  @BusinessRoles(...MANAGERS)
  async update(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Body() dto: UpdateInventoryItemDto,
    @Session() session: UserSession,
    @Req() req: InventoryRequest,
  ) {
    const item = await this.inventoryService.update(
      businessId,
      id,
      dto,
      actorOf(session, req),
    );
    return { message: 'Inventory item updated successfully', item };
  }

  /** "Used in": the recipe lines naming this item (read-only, links to the catalog). */
  @Get(':id/used-in')
  // Pricing v4: recipes are full inventory (Growth), not simple stock.
  @RequireBusinessFeature('inventory')
  @ApiOkResponse({ type: UsedInResponseDto })
  async usedIn(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
  ) {
    return this.recipeService.usedIn(businessId, id);
  }

  @Get(':id/movements')
  @ApiOkResponse({ type: StockMovementListResponseDto })
  async getMovements(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Req() req: InventoryRequest,
    @Query() query: StockMovementQueryDto,
  ) {
    const kind = query.kind;
    const p = clampPagination(query.limit, query.offset);
    return this.inventoryService.getMovements(
      businessId,
      id,
      { limit: p.limit, offset: p.offset, kind: kind?.slice(0, 30) },
      canSeeStockCost(roleOf(req)),
    );
  }

  /** Legacy alias of `GET :id/movements` (one release). */
  @Get(':id/transactions')
  @ApiOkResponse({ type: StockMovementListResponseDto })
  async getTransactionHistory(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Req() req: InventoryRequest,
    @Query() query: StockMovementQueryDto,
  ) {
    const p = clampPagination(query.limit, query.offset);
    return this.inventoryService.getMovements(
      businessId,
      id,
      { limit: p.limit, offset: p.offset },
      canSeeStockCost(roleOf(req)),
    );
  }

  @Post(':id/movements')
  @ApiCreatedResponse({ type: StockMovementResultDto })
  @BusinessRoles(...MANAGERS, USER_ROLES.STAFF)
  async postMovement(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Body() dto: StockMovementDto,
    @Session() session: UserSession,
    @Req() req: InventoryRequest,
  ) {
    // Pricing v4: simple stock adds, removes and adjusts; waste is Growth.
    if (dto.kind === 'waste') assertFeatureOpen(stateOf(req), 'inventory');
    const result = await this.inventoryService.postMovement(
      businessId,
      id,
      dto,
      actorOf(session, req),
    );
    return {
      message: result.movement ? 'Stock updated' : 'No change',
      ...result,
    };
  }

  /** Legacy alias of `POST :id/movements` (one release), same role rules. */
  @Post(':id/transaction')
  @ApiCreatedResponse({ type: StockMovementResultDto })
  @BusinessRoles(...MANAGERS, USER_ROLES.STAFF)
  async processTransaction(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Body() dto: StockTransactionDto,
    @Session() session: UserSession,
    @Req() req: InventoryRequest,
  ) {
    if (dto.type === 'waste') assertFeatureOpen(stateOf(req), 'inventory');
    const result = await this.inventoryService.processStockTransaction(
      businessId,
      id,
      dto,
      actorOf(session, req),
    );
    return { message: 'Stock transaction processed successfully', ...result };
  }

  @Delete(':id')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: InventoryMessageResponseDto })
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.FRANCHISE_OWNER,
  )
  async delete(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Session() session: UserSession,
    @Req() req: InventoryRequest,
  ) {
    await this.inventoryService.delete(businessId, id, actorOf(session, req));
    return { message: 'Inventory item archived' };
  }
}
