import {
  Injectable,
  Logger,
  NotFoundException,
  ConflictException,
} from '@nestjs/common';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { MenuService } from 'src/modules/menu/menu.service';
import { AuditLogService } from 'src/lib/common';
import {
  assertKdsScreenLimit,
  lockBusinessKitchenScreens,
} from 'src/lib/billing';
import { CreateStationDto, UpdateStationDto } from './dto';
import type { CategoryRouteResponseDto } from './dto';

/**
 * Pricing v4: room for one more kitchen screen (`KDS_SCREEN_LIMITS`),
 * counted under the business's station lock in this transaction.
 */
async function reserveKitchenScreen(
  tx: Parameters<Parameters<PrismaService['$transaction']>[0]>[0],
  businessId: string,
): Promise<void> {
  await lockBusinessKitchenScreens(tx, businessId);
  await assertKdsScreenLimit(tx, businessId);
}

/**
 * Switching an inactive station back on adds a kitchen screen. Pricing v4
 * L3: whether it is inactive is read again under the lock, in the same
 * transaction as the update, so two reactivations can't both slip in.
 */
async function reserveIfReactivating(
  tx: Parameters<Parameters<PrismaService['$transaction']>[0]>[0],
  businessId: string,
  stationId: string,
  dto: UpdateStationDto,
): Promise<void> {
  if (dto.isActive !== true) return;
  await lockBusinessKitchenScreens(tx, businessId);
  const current = await tx.kitchenStation.findFirst({
    where: { id: stationId, businessId },
    select: { isActive: true },
  });
  if (current && !current.isActive) await assertKdsScreenLimit(tx, businessId);
}

@Injectable()
export class KitchenStationService {
  private readonly logger = new Logger(KitchenStationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLogService: AuditLogService,
    private readonly menuService: MenuService,
  ) {}

  async findAll(businessId: string, includeInactive = false) {
    const stations = await this.prisma.kitchenStation.findMany({
      where: includeInactive ? { businessId } : { businessId, isActive: true },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    });

    return { stations };
  }

  async findById(businessId: string, stationId: string) {
    const station = await this.prisma.kitchenStation.findFirst({
      where: { id: stationId, businessId },
    });

    if (!station) {
      throw new NotFoundException('Kitchen station not found');
    }

    return { station };
  }

  async create(businessId: string, userId: string, dto: CreateStationDto) {
    await this.validateExclusiveCategories(businessId, dto.categoryIds);

    // Pricing v4: each active station is a kitchen screen; Starter runs
    // one (`KDS_SCREEN_LIMITS`). Counted and inserted under the lock.
    const station = await this.prisma.$transaction(async (tx) => {
      await reserveKitchenScreen(tx, businessId);
      return tx.kitchenStation.create({
        data: {
          businessId,
          name: dto.name,
          displayColor: dto.displayColor ?? '#6366f1',
          categoryIds: dto.categoryIds,
          sortOrder: dto.sortOrder ?? 0,
        },
      });
    });

    await this.auditLogService.create(
      businessId,
      userId,
      'CREATE',
      'kitchen_station',
      station.id,
      { name: dto.name, categoryIds: dto.categoryIds },
    );

    this.logger.log(
      `Kitchen station "${station.name}" created for restaurant ${businessId} by user ${userId}`,
    );

    return { message: 'Kitchen station created', station };
  }

  async update(
    businessId: string,
    stationId: string,
    userId: string,
    dto: UpdateStationDto,
  ) {
    const existing = await this.prisma.kitchenStation.findFirst({
      where: { id: stationId, businessId },
    });

    if (!existing) {
      throw new NotFoundException('Kitchen station not found');
    }

    if (dto.categoryIds !== undefined) {
      await this.validateExclusiveCategories(
        businessId,
        dto.categoryIds,
        stationId,
      );
    }

    const station = await this.prisma.$transaction(async (tx) => {
      await reserveIfReactivating(tx, businessId, stationId, dto);
      return tx.kitchenStation.update({
        where: { id: stationId },
        data: {
          ...(dto.name !== undefined && { name: dto.name }),
          ...(dto.displayColor !== undefined && {
            displayColor: dto.displayColor,
          }),
          ...(dto.categoryIds !== undefined && {
            categoryIds: dto.categoryIds,
          }),
          ...(dto.sortOrder !== undefined && { sortOrder: dto.sortOrder }),
          ...(dto.isActive !== undefined && { isActive: dto.isActive }),
        },
      });
    });

    await this.auditLogService.create(
      businessId,
      userId,
      'UPDATE',
      'kitchen_station',
      stationId,
      { changes: dto },
    );

    this.logger.log(
      `Kitchen station "${station.name}" updated for restaurant ${businessId} by user ${userId}`,
    );

    return { message: 'Kitchen station updated', station };
  }

  async delete(businessId: string, stationId: string, userId: string) {
    const station = await this.prisma.kitchenStation.findFirst({
      where: { id: stationId, businessId },
    });

    if (!station) {
      throw new NotFoundException('Kitchen station not found');
    }

    // Check for active orders with items matching this station's categories
    if (station.categoryIds.length > 0) {
      const activeOrders = await this.prisma.order.findMany({
        where: {
          businessId,
          status: 'active',
          deletedAt: null,
        },
        select: { id: true, items: true },
      });

      const hasMatchingItems = activeOrders.some((order) => {
        const items = order.items as Array<{ categoryId?: string }>;
        return items.some(
          (item) =>
            item.categoryId && station.categoryIds.includes(item.categoryId),
        );
      });

      if (hasMatchingItems) {
        throw new ConflictException(
          'Cannot deactivate this station: there are active orders with items from its assigned categories',
        );
      }
    }

    // Soft-delete: set isActive to false
    await this.prisma.kitchenStation.update({
      where: { id: stationId },
      data: { isActive: false },
    });

    await this.auditLogService.create(
      businessId,
      userId,
      'DELETE',
      'kitchen_station',
      stationId,
      { name: station.name },
    );

    this.logger.log(
      `Kitchen station "${station.name}" deactivated for restaurant ${businessId} by user ${userId}`,
    );

    return { message: 'Kitchen station deactivated' };
  }

  /**
   * Route a category to one station, or to none (`stationId: null`), from the
   * category form. Categories are exclusive to a station, so this takes the
   * category off every other station of the business in the same
   * transaction. 404 for a category not on this business's menu or a station
   * that isn't this business's (or is inactive).
   */
  async routeCategory(
    businessId: string,
    categoryId: string,
    stationId: string | null,
    userId: string,
  ): Promise<CategoryRouteResponseDto> {
    const categories = await this.menuService.getCategories(businessId);
    if (!categories.some((c) => c.id === categoryId)) {
      throw new NotFoundException('Category not found');
    }
    if (stationId) {
      const station = await this.prisma.kitchenStation.findFirst({
        where: { id: stationId, businessId, isActive: true },
        select: { id: true },
      });
      if (!station) throw new NotFoundException('Kitchen station not found');
    }

    const previous = await this.prisma.$transaction(async (tx) => {
      // `categoryIds` is read, changed and written back: lock this
      // business's station rows first so two routing edits can't interleave.
      await tx.$queryRaw`SELECT id FROM kitchen_stations WHERE business_id = ${businessId} FOR UPDATE`;
      const holding = await tx.kitchenStation.findMany({
        where: { businessId, categoryIds: { has: categoryId } },
        select: { id: true, categoryIds: true },
      });
      for (const s of holding) {
        if (s.id === stationId) continue;
        await tx.kitchenStation.updateMany({
          where: { id: s.id, businessId },
          data: {
            categoryIds: s.categoryIds.filter((id) => id !== categoryId),
          },
        });
      }
      if (stationId && !holding.some((s) => s.id === stationId)) {
        const target = await tx.kitchenStation.findFirst({
          where: { id: stationId, businessId, isActive: true },
          select: { categoryIds: true },
        });
        if (!target) throw new NotFoundException('Kitchen station not found');
        await tx.kitchenStation.updateMany({
          where: { id: stationId, businessId },
          data: { categoryIds: [...target.categoryIds, categoryId] },
        });
      }
      return holding.map((s) => s.id);
    });

    await this.auditLogService.create(
      businessId,
      userId,
      'UPDATE',
      'kitchen_station',
      stationId ?? categoryId,
      { categoryId, stationId, previousStationIds: previous },
    );

    return {
      message: stationId
        ? 'Category routed to the station'
        : 'Category removed from its station',
      categoryId,
      stationId,
    };
  }

  async getUnassignedCategories(businessId: string) {
    const categories = await this.menuService.getCategories(businessId);
    const stations = await this.prisma.kitchenStation.findMany({
      where: { businessId, isActive: true },
      select: { categoryIds: true },
    });

    const assignedIds = new Set(stations.flatMap((s) => s.categoryIds));

    // A ready-to-serve category (bottled water) needs no station: its items
    // never reach the kitchen, so it isn't "missing" one.
    return {
      categories: categories
        .filter((c) => !assignedIds.has(c.id) && c.requiresKitchen !== false)
        .map((c) => ({ id: c.id, name: c.name })),
    };
  }

  private async validateExclusiveCategories(
    businessId: string,
    categoryIds: string[],
    excludeStationId?: string,
  ) {
    if (categoryIds.length === 0) return;

    const where: any = { businessId, isActive: true };
    if (excludeStationId) where.id = { not: excludeStationId };

    const existingStations = await this.prisma.kitchenStation.findMany({
      where,
      select: { id: true, name: true, categoryIds: true },
    });

    for (const station of existingStations) {
      const overlap = categoryIds.filter((id) =>
        station.categoryIds.includes(id),
      );
      if (overlap.length > 0) {
        throw new ConflictException(
          `Some categories are already assigned to station "${station.name}"`,
        );
      }
    }
  }
}
