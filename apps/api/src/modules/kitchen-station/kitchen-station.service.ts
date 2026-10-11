import {
  Injectable,
  Logger,
  NotFoundException,
  ConflictException,
} from '@nestjs/common';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { MenuService } from 'src/modules/menu/menu.service';
import { AuditLogService } from 'src/lib/common';
import { CreateStationDto, UpdateStationDto } from './dto';
import type { CategoryRouteResponseDto } from './dto';

@Injectable()
export class KitchenStationService {
  private readonly logger = new Logger(KitchenStationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLogService: AuditLogService,
    private readonly menuService: MenuService,
  ) {}

  async findAll(restaurantId: string, includeInactive = false) {
    const stations = await this.prisma.kitchenStation.findMany({
      where: includeInactive ? { restaurantId } : { restaurantId, isActive: true },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    });

    return { stations };
  }

  async findById(restaurantId: string, stationId: string) {
    const station = await this.prisma.kitchenStation.findFirst({
      where: { id: stationId, restaurantId },
    });

    if (!station) {
      throw new NotFoundException('Kitchen station not found');
    }

    return { station };
  }

  async create(restaurantId: string, userId: string, dto: CreateStationDto) {
    await this.validateExclusiveCategories(restaurantId, dto.categoryIds);

    const station = await this.prisma.kitchenStation.create({
      data: {
        restaurantId,
        name: dto.name,
        displayColor: dto.displayColor ?? '#6366f1',
        categoryIds: dto.categoryIds,
        sortOrder: dto.sortOrder ?? 0,
      },
    });

    await this.auditLogService.create(
      restaurantId,
      userId,
      'CREATE',
      'kitchen_station',
      station.id,
      { name: dto.name, categoryIds: dto.categoryIds },
    );

    this.logger.log(
      `Kitchen station "${station.name}" created for restaurant ${restaurantId} by user ${userId}`,
    );

    return { message: 'Kitchen station created', station };
  }

  async update(
    restaurantId: string,
    stationId: string,
    userId: string,
    dto: UpdateStationDto,
  ) {
    const existing = await this.prisma.kitchenStation.findFirst({
      where: { id: stationId, restaurantId },
    });

    if (!existing) {
      throw new NotFoundException('Kitchen station not found');
    }

    if (dto.categoryIds !== undefined) {
      await this.validateExclusiveCategories(
        restaurantId,
        dto.categoryIds,
        stationId,
      );
    }

    const station = await this.prisma.kitchenStation.update({
      where: { id: stationId },
      data: {
        ...(dto.name !== undefined && { name: dto.name }),
        ...(dto.displayColor !== undefined && {
          displayColor: dto.displayColor,
        }),
        ...(dto.categoryIds !== undefined && { categoryIds: dto.categoryIds }),
        ...(dto.sortOrder !== undefined && { sortOrder: dto.sortOrder }),
        ...(dto.isActive !== undefined && { isActive: dto.isActive }),
      },
    });

    await this.auditLogService.create(
      restaurantId,
      userId,
      'UPDATE',
      'kitchen_station',
      stationId,
      { changes: dto },
    );

    this.logger.log(
      `Kitchen station "${station.name}" updated for restaurant ${restaurantId} by user ${userId}`,
    );

    return { message: 'Kitchen station updated', station };
  }

  async delete(restaurantId: string, stationId: string, userId: string) {
    const station = await this.prisma.kitchenStation.findFirst({
      where: { id: stationId, restaurantId },
    });

    if (!station) {
      throw new NotFoundException('Kitchen station not found');
    }

    // Check for active orders with items matching this station's categories
    if (station.categoryIds.length > 0) {
      const activeOrders = await this.prisma.order.findMany({
        where: {
          restaurantId,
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
      restaurantId,
      userId,
      'DELETE',
      'kitchen_station',
      stationId,
      { name: station.name },
    );

    this.logger.log(
      `Kitchen station "${station.name}" deactivated for restaurant ${restaurantId} by user ${userId}`,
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
    restaurantId: string,
    categoryId: string,
    stationId: string | null,
    userId: string,
  ): Promise<CategoryRouteResponseDto> {
    const menu = await this.menuService.getMenu(restaurantId);
    if (!menu.categories.some((c) => c.id === categoryId)) {
      throw new NotFoundException('Category not found');
    }
    if (stationId) {
      const station = await this.prisma.kitchenStation.findFirst({
        where: { id: stationId, restaurantId, isActive: true },
        select: { id: true },
      });
      if (!station) throw new NotFoundException('Kitchen station not found');
    }

    const previous = await this.prisma.$transaction(async (tx) => {
      // `categoryIds` is read, changed and written back: lock this
      // business's station rows first so two routing edits can't interleave.
      await tx.$queryRaw`SELECT id FROM kitchen_stations WHERE restaurant_id = ${restaurantId} FOR UPDATE`;
      const holding = await tx.kitchenStation.findMany({
        where: { restaurantId, categoryIds: { has: categoryId } },
        select: { id: true, categoryIds: true },
      });
      for (const s of holding) {
        if (s.id === stationId) continue;
        await tx.kitchenStation.updateMany({
          where: { id: s.id, restaurantId },
          data: {
            categoryIds: s.categoryIds.filter((id) => id !== categoryId),
          },
        });
      }
      if (stationId && !holding.some((s) => s.id === stationId)) {
        const target = await tx.kitchenStation.findFirst({
          where: { id: stationId, restaurantId, isActive: true },
          select: { categoryIds: true },
        });
        if (!target) throw new NotFoundException('Kitchen station not found');
        await tx.kitchenStation.updateMany({
          where: { id: stationId, restaurantId },
          data: { categoryIds: [...target.categoryIds, categoryId] },
        });
      }
      return holding.map((s) => s.id);
    });

    await this.auditLogService.create(
      restaurantId,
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

  async getUnassignedCategories(restaurantId: string) {
    const menu = await this.menuService.getMenu(restaurantId);
    const stations = await this.prisma.kitchenStation.findMany({
      where: { restaurantId, isActive: true },
      select: { categoryIds: true },
    });

    const assignedIds = new Set(stations.flatMap((s) => s.categoryIds));

    // A ready-to-serve category (bottled water) needs no station: its items
    // never reach the kitchen, so it isn't "missing" one.
    return {
      categories: menu.categories
        .filter((c) => !assignedIds.has(c.id) && c.requiresKitchen !== false)
        .map((c) => ({ id: c.id, name: c.name })),
    };
  }

  private async validateExclusiveCategories(
    restaurantId: string,
    categoryIds: string[],
    excludeStationId?: string,
  ) {
    if (categoryIds.length === 0) return;

    const where: any = { restaurantId, isActive: true };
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
