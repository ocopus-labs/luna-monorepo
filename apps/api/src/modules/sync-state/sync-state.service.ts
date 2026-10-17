import { Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { dbFanoutLimit, limitConcurrency } from 'src/lib/db';
import { CapabilitiesService } from 'src/modules/capabilities';
import type { RequestBusinessUser } from 'src/lib/common/types/business-user.type';
import { headCursor, minCursor } from 'src/lib/sync';
import type { SyncStateResponseDto } from './dto/sync-state.dto';

/** Only the numeric section versions of `settings.versions` (BE-SET-02). */
export function settingsVersionsOf(settings: unknown): Record<string, number> {
  const versions =
    settings && typeof settings === 'object'
      ? (settings as { versions?: unknown }).versions
      : undefined;
  if (!versions || typeof versions !== 'object') return {};
  const out: Record<string, number> = {};
  for (const [section, v] of Object.entries(versions)) {
    if (typeof v === 'number' && Number.isFinite(v) && v > 0) out[section] = v;
  }
  return out;
}

/**
 * BE-READ-01: the read layer's cheap freshness probe. Every read below is
 * scoped by the tenant id `BusinessAccessGuard` just authorised, and selects
 * only version columns.
 */
@Injectable()
export class SyncStateService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly capabilities: CapabilitiesService,
    private readonly config: ConfigService,
  ) {}

  async forMember(
    businessId: string,
    member: RequestBusinessUser,
    now: Date = new Date(),
  ): Promise<SyncStateResponseDto> {
    // OFF-02a: the feed head and the oldest cursor still served, read BEFORE
    // the versions. A cursor older than the versions only replays changes
    // (idempotent); one newer than them would skip an edit that committed in
    // between. Global positions, not tenant data (the feed filters by
    // business).
    const [cursor, oldest] = await Promise.all([
      headCursor(this.prisma),
      minCursor(this.prisma),
    ]);
    // At most DB_FANOUT_LIMIT reads at once (throughput-tuning §5).
    const run = limitConcurrency(dbFanoutLimit());
    const [business, menu, areas, stations, caps] = await Promise.all([
      run(() =>
        this.prisma.restaurant.findUnique({
          where: { id: businessId },
          select: { settings: true },
        }),
      ),
      run(() =>
        this.prisma.menuItem.findFirst({
          where: { restaurantId: businessId },
          orderBy: { createdAt: 'asc' },
          select: { revision: true, menuVersion: true },
        }),
      ),
      run(() =>
        this.prisma.floorArea.findMany({
          where: { restaurantId: businessId },
          select: { id: true, layoutVersion: true },
        }),
      ),
      run(() =>
        this.prisma.kitchenStation.aggregate({
          where: { restaurantId: businessId },
          _count: { _all: true },
          _max: { updatedAt: true },
        }),
      ),
      run(() => this.capabilities.forMember(businessId, member, now)),
    ]);
    if (!business) {
      throw new NotFoundException({
        code: 'BUSINESS_NOT_FOUND',
        message: 'Business not found',
      });
    }

    const minVersion = this.config.get<string>('CLIENT_MIN_VERSION')?.trim();
    return {
      serverTime: now.toISOString(),
      menu: {
        revision: menu?.revision ?? 0,
        publishedVersion: menu ? Number(menu.menuVersion) : 1,
      },
      settings: settingsVersionsOf(business.settings),
      floor: {
        areas: Object.fromEntries(areas.map((a) => [a.id, a.layoutVersion])),
      },
      stations: {
        version: `${stations._count._all}-${stations._max.updatedAt?.getTime() ?? 0}`,
      },
      capabilities: { hash: caps.version },
      client: { minVersion: minVersion || null },
      changes: { cursor, minCursor: oldest },
    };
  }
}
