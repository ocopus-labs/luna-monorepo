import {
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import {
  orderCallNumber,
  resolveBusinessPalette,
  resolveDisplaySettings,
  type BusinessPalette,
} from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import {
  accessCacheKeys,
  assertBusinessPubliclyUsable,
  type AccessCache,
  loadCachedMembership,
  publicTimeZone,
  resolveBusinessMembership,
} from 'src/lib/common';

/**
 * BE-ORD-07: how long a collected order stays on the hall board's
 * "Picked up" column, by its `actualCompletionTime`. Staff only (D5).
 */
export const DISPLAY_RECENT_MINUTES = 30;

/** BE-PUB-04: the slug lookup is cached this long (busted on settings write). */
export const DISPLAY_BOARD_CACHE_MS = 30_000;

/**
 * An unknown slug is remembered this long, so a caller rotating made-up slugs
 * (each one its own IP + slug throttle bucket) costs one lookup per slug per
 * window, not one per request. Short, so a new business's board appears fast.
 */
export const DISPLAY_UNKNOWN_SLUG_CACHE_MS = 10_000;

/** BE-PUB-05: N boards refetching on one ping share one query for this long. */
export const DISPLAY_QUEUE_MEMO_MS = 1_000;

/** What a board needs to know about its business, cached per slug. */
export interface DisplayBoardRef {
  readonly id: string;
  readonly name: string;
  readonly logo: string | null;
  readonly status: string;
  readonly timezone: string;
  readonly palette: BusinessPalette;
  readonly publicBoard: boolean;
  readonly readyWindowMinutes: number;
}

/** How long a board version marker lives in the shared cache. */
const DISPLAY_VERSION_TTL_MS = 10 * 60_000;

/** Who is looking: a member of the business gets the staff hall board's feed. */
export type DisplayAudience = 'member' | 'public';

export interface DisplayQueueOrder {
  readonly id: string;
  readonly orderNumber: string;
  readonly dailyNumber: number | null;
  /** The number on the receipt and the tracker (D7). */
  readonly callNumber: string;
  readonly status: string;
  readonly orderType: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  /** When it last became ready (ready/serving only, else null). */
  readonly readyAt: string | null;
  readonly completedAt: string | null;
}

export interface DisplayQueue {
  readonly businessName: string;
  readonly businessLogo: string | null;
  /** IANA zone for the board clock (Asia/Kolkata when unset, D19). */
  readonly timezone: string;
  readonly palette: BusinessPalette;
  readonly readyWindowMinutes: number;
  /** The server's clock, so a TV with a wrong clock can correct its window. */
  readonly serverTime: string;
  readonly orders: DisplayQueueOrder[];
}

const OPEN_STATUSES = ['active', 'preparing', 'ready', 'serving'];
const READY_STATUSES = new Set(['ready', 'serving']);

/** BE-PUB-01: the board is off (or unknown) for this caller; same as no slug. */
function boardNotFound(): NotFoundException {
  return new NotFoundException({
    code: 'BUSINESS_NOT_FOUND',
    message: 'Business not found.',
  });
}

function isoOrNull(value: unknown): string | null {
  if (typeof value !== 'string' || value === '') return null;
  return Number.isNaN(Date.parse(value)) ? null : value;
}

@Injectable()
export class DisplayService {
  /** `${businessId}:${audience}` → the in-flight or settled order list. */
  private readonly memo = new Map<
    string,
    { at: number; orders: Promise<DisplayQueueOrder[]> }
  >();

  constructor(
    private readonly prisma: PrismaService,
    @Optional() @Inject(CACHE_MANAGER) private readonly cache?: AccessCache,
  ) {}

  /**
   * The business behind a board slug, or null for an unknown slug. Cached
   * 30 s (BE-PUB-04); `bumpBusinessContextVersion` drops the entry on any
   * settings, status or identity change.
   */
  async resolveBoard(slug: string): Promise<DisplayBoardRef | null> {
    const key = accessCacheKeys.displayBoard(slug);
    const cached = await this.cacheGet<DisplayBoardRef | { missing: true }>(
      key,
    );
    if (cached) return 'missing' in cached ? null : cached;

    const row = await this.prisma.restaurant.findUnique({
      where: { slug },
      select: {
        id: true,
        name: true,
        logo: true,
        status: true,
        timezone: true,
        settings: true,
      },
    });
    if (!row) {
      await this.cache
        ?.set(key, { missing: true }, DISPLAY_UNKNOWN_SLUG_CACHE_MS)
        .catch(() => undefined);
      return null;
    }
    const settings = (row.settings ?? {}) as Record<string, unknown>;
    const display = resolveDisplaySettings(settings);
    const ref: DisplayBoardRef = {
      id: row.id,
      name: row.name,
      logo: row.logo ?? null,
      status: row.status,
      timezone: publicTimeZone(row.timezone),
      palette: resolveBusinessPalette(settings.palette),
      publicBoard: display.publicBoard,
      readyWindowMinutes: display.readyWindowMinutes,
    };
    await this.cache
      ?.set(key, ref, DISPLAY_BOARD_CACHE_MS)
      .catch(() => undefined);
    return ref;
  }

  /** A signed-in member of the business sees the staff feed (BE-PUB-01). */
  async audienceOf(
    board: DisplayBoardRef,
    userId: string | null | undefined,
  ): Promise<DisplayAudience> {
    if (!userId) return 'public';
    const membership = this.cache
      ? await loadCachedMembership(this.cache, this.prisma, userId, board.id)
      : await resolveBusinessMembership(this.prisma, userId, board.id);
    return membership ? 'member' : 'public';
  }

  /**
   * The display queue: order numbers and status only, never a customer field
   * (ORD-FR-63, brief §7.1).
   *
   * - Anonymous callers are served only when the business turned the public
   *   board on (D1); otherwise 404, the same as an unknown slug.
   * - Public: Preparing (`active`, `preparing`) and Ready (`ready`, `serving`)
   *   whose `readyAt` is inside the ready window (BE-PUB-03); no delivery
   *   orders (D6) and no Picked up rows (D5).
   * - Members (the staff hall board): every open order plus Picked up =
   *   completed in the last {@link DISPLAY_RECENT_MINUTES} minutes.
   * - `pending_approval` never shows: the kitchen hasn't accepted it.
   */
  async getDisplayQueue(
    slug: string,
    userId?: string | null,
    now: Date = new Date(),
  ): Promise<DisplayQueue> {
    const board = await this.resolveBoard(slug);
    if (!board) throw boardNotFound();
    const audience = await this.audienceOf(board, userId);
    // A board that is off answers like an unknown slug, before any status
    // is revealed (BE-PUB-01: indistinguishable on purpose).
    if (audience === 'public' && !board.publicBoard) throw boardNotFound();
    // Suspended / deleted businesses are closed to the public (M4).
    assertBusinessPubliclyUsable(board.status);

    const version = await this.versionOf(board.id);
    const orders = await this.memoised(board, audience, version, now);
    return {
      businessName: board.name,
      businessLogo: board.logo,
      timezone: board.timezone,
      palette: board.palette,
      readyWindowMinutes: board.readyWindowMinutes,
      serverTime: now.toISOString(),
      orders,
    };
  }

  /**
   * BE-PUB-05: the business's board changed (called before every display
   * ping). Drops this process's memo and moves the shared version marker, so
   * a board refetching through another API process misses its memo too.
   */
  async changed(businessId: string): Promise<void> {
    for (const key of this.memo.keys()) {
      if (key.startsWith(`${businessId}:`)) this.memo.delete(key);
    }
    await this.cache
      ?.set(
        `display-ver:${businessId}`,
        `${Date.now()}.${Math.random().toString(36).slice(2, 8)}`,
        DISPLAY_VERSION_TTL_MS,
      )
      .catch(() => undefined);
  }

  private async versionOf(businessId: string): Promise<string> {
    const v = await this.cacheGet<string>(`display-ver:${businessId}`);
    return typeof v === 'string' ? v : '0';
  }

  /** A shared-cache read that treats an outage as a miss. */
  private async cacheGet<T>(key: string): Promise<T | undefined> {
    if (!this.cache) return undefined;
    try {
      return (await this.cache.get<T>(key)) ?? undefined;
    } catch {
      return undefined;
    }
  }

  private memoised(
    board: DisplayBoardRef,
    audience: DisplayAudience,
    version: string,
    now: Date,
  ): Promise<DisplayQueueOrder[]> {
    const key = `${board.id}:${audience}:${version}`;
    const hit = this.memo.get(key);
    if (hit && now.getTime() - hit.at < DISPLAY_QUEUE_MEMO_MS)
      return hit.orders;

    const orders = this.loadOrders(board, audience, now);
    this.memo.set(key, { at: now.getTime(), orders });
    // A failed read must not be served to the next caller.
    orders.catch(() => {
      if (this.memo.get(key)?.orders === orders) this.memo.delete(key);
    });
    if (this.memo.size > 2_000) {
      for (const [k, v] of this.memo) {
        if (now.getTime() - v.at >= DISPLAY_QUEUE_MEMO_MS) this.memo.delete(k);
      }
    }
    return orders;
  }

  private async loadOrders(
    board: DisplayBoardRef,
    audience: DisplayAudience,
    now: Date,
  ): Promise<DisplayQueueOrder[]> {
    const select = {
      id: true,
      orderNumber: true,
      dailyNumber: true,
      status: true,
      orderType: true,
      createdAt: true,
      updatedAt: true,
      timestamps: true,
      actualCompletionTime: true,
    } as const;
    const isPublic = audience === 'public';
    const since = new Date(now.getTime() - DISPLAY_RECENT_MINUTES * 60_000);

    const open = await this.prisma.order.findMany({
      where: {
        restaurantId: board.id,
        status: { in: OPEN_STATUSES },
        deletedAt: null,
        // D6: delivery is deferred; a courier order isn't called at the counter.
        ...(isPublic ? { orderType: { not: 'delivery' } } : {}),
      },
      select,
      orderBy: { updatedAt: 'desc' },
    });
    // Picked up (BE-ORD-07) is the staff hall board's column only (D5).
    const done = isPublic
      ? []
      : await this.prisma.order.findMany({
          where: {
            restaurantId: board.id,
            status: 'completed',
            deletedAt: null,
            actualCompletionTime: { gte: since },
          },
          select,
          orderBy: { actualCompletionTime: 'desc' },
          take: 50,
        });

    const windowStart = now.getTime() - board.readyWindowMinutes * 60_000;
    return [...open, ...done].flatMap((order) => {
      const ready = READY_STATUSES.has(order.status);
      const stamps = (order.timestamps ?? {}) as Record<string, unknown>;
      const readyAt = ready
        ? (isoOrNull(stamps.readyAt) ?? order.updatedAt.toISOString())
        : null;
      // BE-PUB-03: a ready order leaves the public board after the window,
      // so a refetch never brings it back. `readyAt` resets on every move
      // into ready (order.service), so ready → preparing → ready starts over.
      if (isPublic && readyAt && Date.parse(readyAt) < windowStart) return [];
      return [
        {
          id: order.id,
          orderNumber: order.orderNumber,
          dailyNumber: order.dailyNumber ?? null,
          callNumber: orderCallNumber(order.orderNumber, order.dailyNumber),
          status: order.status,
          orderType: order.orderType,
          createdAt: order.createdAt.toISOString(),
          updatedAt: order.updatedAt.toISOString(),
          readyAt,
          completedAt: order.actualCompletionTime
            ? order.actualCompletionTime.toISOString()
            : null,
        },
      ];
    });
  }
}
