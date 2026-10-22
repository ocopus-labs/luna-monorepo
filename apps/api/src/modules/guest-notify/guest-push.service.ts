import { createHash } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { GUEST_PUSH_LIMITS } from '@ocopus/domain';
import type { Prisma } from '@prisma/client';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { PushConfigService } from 'src/modules/push';
import { isAllowedWebPushEndpoint } from 'src/modules/push/config/push.config';
import { encryptField, openContact } from 'src/lib/crypto';
import { assertBusinessPubliclyUsable } from 'src/lib/common/utils/access-cache.util';
import {
  TERMINAL_ORDER_STATUSES,
  orderTrackingExpired,
} from 'src/lib/common/utils/order-tracking-retention.util';
import { toServerLocale } from 'src/lib/i18n/locale';
import type {
  GuestPushConfigDto,
  GuestPushDeviceDto,
  GuestPushSubscribeDto,
  GuestPushSubscriptionDto,
} from './dto/guest-notify.dto';

/** Hex SHA-256 of an endpoint: the only readable copy (de-duplication). */
export function guestPushAddressHash(endpoint: string): string {
  return createHash('sha256')
    .update(`webpush:${endpoint}`, 'utf8')
    .digest('hex');
}

/** "Chrome on Android"; trimmed, one line, never a person's words. */
function cleanLabel(raw: unknown): string {
  const s =
    typeof raw === 'string' ? raw.replace(/[\r\n\t]+/g, ' ').trim() : '';
  return s.slice(0, 60) || 'Browser';
}

function notFound(): NotFoundException {
  return new NotFoundException({
    code: 'GUEST_PUSH_NOT_FOUND',
    message: 'These notifications are already off.',
  });
}

/** The order behind a tracking link, as the subscribe/remove routes need it. */
interface TrackedOrder {
  id: string;
  restaurantId: string;
  status: string;
  endCustomerId: string | null;
}

/**
 * Guest web push subscriptions (consumer-pages-plan v2 §10, CX10).
 *
 * A guest turns updates on from the tracker ("Get updates on this order",
 * one tap, and only then does the browser ask) or from their account. The
 * row is scoped to the guest's account when they are signed in and the order
 * is theirs (every future order then reaches that browser), else to the one
 * order behind the link. The endpoint and keys are sealed with
 * `encryptField`; the hash alone finds a row. Every query names the scope it
 * was proven for: the signed-in account's id, or the order id resolved from
 * the token (with its `restaurantId`).
 */
@Injectable()
export class GuestPushService {
  private readonly logger = new Logger(GuestPushService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly push: PushConfigService,
  ) {}

  config(): GuestPushConfigDto {
    const on = this.push.isChannelOn('webpush');
    return {
      enabled: on,
      vapidPublicKey: on ? (this.push.config.vapid?.publicKey ?? null) : null,
    };
  }

  /** The live order behind a tracking link (404 unknown, 409 ended). */
  private async trackedOrder(token: string, now: Date): Promise<TrackedOrder> {
    if (typeof token !== 'string' || !token || token.length > 200)
      throw notFound();
    const order = await this.prisma.order.findUnique({
      where: { trackingToken: token },
      select: {
        id: true,
        restaurantId: true,
        status: true,
        deletedAt: true,
        customerInfo: true,
        actualCompletionTime: true,
        timestamps: true,
        updatedAt: true,
      },
    });
    if (!order || order.deletedAt) throw notFound();
    const business = await this.prisma.restaurant.findUnique({
      where: { id: order.restaurantId },
      select: { status: true },
    });
    assertBusinessPubliclyUsable(business?.status);
    if (orderTrackingExpired(order, now)) throw notFound();
    const info = openContact(order.customerInfo) as { endCustomerId?: unknown };
    return {
      id: order.id,
      restaurantId: order.restaurantId,
      status: order.status,
      endCustomerId:
        typeof info?.endCustomerId === 'string' ? info.endCustomerId : null,
    };
  }

  /**
   * `POST public/push/subscribe`. Idempotent per browser and scope: a second
   * call refreshes the keys and `lastUsedAt`. Caps: 10 browsers per account
   * (the least recently used goes), 5 per order.
   */
  async subscribe(
    dto: GuestPushSubscribeDto,
    viewer: { endCustomerId: string | null },
    now: Date = new Date(),
  ): Promise<GuestPushSubscriptionDto> {
    if (!this.push.isChannelOn('webpush')) {
      throw new ServiceUnavailableException({
        code: 'GUEST_PUSH_UNAVAILABLE',
        message: 'Browser notifications aren’t available right now.',
      });
    }
    if (!isAllowedWebPushEndpoint(dto.endpoint)) {
      throw new BadRequestException({
        code: 'PUSH_ENDPOINT_NOT_ALLOWED',
        message: 'This browser’s push service isn’t supported.',
      });
    }

    // Exactly one of the account or the order (the table's CHECK).
    let scope: {
      endCustomerId: string | null;
      orderId: string | null;
      restaurantId: string | null;
    };
    if (dto.trackingToken) {
      const order = await this.trackedOrder(dto.trackingToken, now);
      if (TERMINAL_ORDER_STATUSES.includes(order.status)) {
        throw new ConflictException({
          code: 'GUEST_PUSH_ORDER_CLOSED',
          message: 'This order has ended, so there’s nothing more to tell you.',
        });
      }
      scope =
        viewer.endCustomerId && order.endCustomerId === viewer.endCustomerId
          ? {
              endCustomerId: viewer.endCustomerId,
              orderId: null,
              restaurantId: null,
            }
          : {
              endCustomerId: null,
              orderId: order.id,
              restaurantId: order.restaurantId,
            };
    } else if (viewer.endCustomerId) {
      scope = {
        endCustomerId: viewer.endCustomerId,
        orderId: null,
        restaurantId: null,
      };
    } else {
      throw new BadRequestException({
        code: 'GUEST_PUSH_SCOPE_REQUIRED',
        message: 'Open your order or sign in to turn on notifications.',
      });
    }

    const addressHash = guestPushAddressHash(dto.endpoint);
    const sealed = {
      endpoint: encryptField(dto.endpoint),
      p256dh: encryptField(dto.keys.p256dh),
      auth: encryptField(dto.keys.auth),
      locale: toServerLocale(dto.locale),
      deviceLabel: cleanLabel(dto.deviceLabel),
      failureCount: 0,
      lastUsedAt: now,
    };
    const account = !!scope.endCustomerId;
    const owner: Prisma.GuestPushSubscriptionWhereInput = account
      ? { endCustomerId: scope.endCustomerId }
      : { orderId: scope.orderId, restaurantId: scope.restaurantId };

    const row = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.guestPushSubscription.findFirst({
        where: { addressHash, ...owner },
        select: { id: true },
      });
      if (!existing && dto.refresh) return null;
      const saved = existing
        ? await tx.guestPushSubscription.update({
            where: { id: existing.id },
            data: sealed,
            select: { id: true },
          })
        : await tx.guestPushSubscription.create({
            data: { addressHash, ...sealed, ...scope },
            select: { id: true },
          });
      // A browser that follows an order by its link and also the account
      // gets one push, not two: the sender de-duplicates by address hash.
      // The caps: the least recently used goes first.
      const cap = account
        ? GUEST_PUSH_LIMITS.maxPerAccount
        : GUEST_PUSH_LIMITS.maxPerOrder;
      const all = await tx.guestPushSubscription.findMany({
        where: owner,
        select: { id: true },
        orderBy: [{ lastUsedAt: 'desc' }, { createdAt: 'desc' }],
      });
      const evict = all
        .filter((r) => r.id !== saved.id)
        .slice(cap - 1)
        .map((r) => r.id);
      if (evict.length) {
        await tx.guestPushSubscription.deleteMany({
          where: { ...owner, id: { in: evict } },
        });
      }
      return saved;
    });
    // A refresh for a row that was removed meanwhile: it stays removed.
    if (!row) throw notFound();
    // Never the endpoint: the id and the scope kind only.
    this.logger.log(
      `Guest push ${row.id} on (${account ? 'account' : 'order'})`,
    );
    return { id: row.id, scope: account ? 'account' : 'order' };
  }

  /**
   * `DELETE public/push/:id`: the account that owns it (signed in), or the
   * holder of the order's link. Anyone else gets the same 404.
   */
  async remove(
    id: string,
    proof: { endCustomerId: string | null; trackingToken?: string | null },
    now: Date = new Date(),
  ): Promise<{ removed: true }> {
    const or: Prisma.GuestPushSubscriptionWhereInput[] = [];
    if (proof.endCustomerId) or.push({ endCustomerId: proof.endCustomerId });
    if (proof.trackingToken) {
      let order: TrackedOrder | null = null;
      try {
        order = await this.trackedOrder(proof.trackingToken, now);
      } catch {
        order = null;
      }
      if (order)
        or.push({ orderId: order.id, restaurantId: order.restaurantId });
    }
    if (!or.length) throw notFound();
    const { count } = await this.prisma.guestPushSubscription.deleteMany({
      where: { id, OR: or },
    });
    if (count === 0) throw notFound();
    this.logger.log(`Guest push ${id} off`);
    return { removed: true };
  }

  /** The account's browsers (`GET customer-auth/me/notifications`). */
  async devices(endCustomerId: string): Promise<GuestPushDeviceDto[]> {
    const rows = await this.prisma.guestPushSubscription.findMany({
      where: { endCustomerId },
      select: {
        id: true,
        deviceLabel: true,
        createdAt: true,
        lastUsedAt: true,
      },
      orderBy: { lastUsedAt: 'desc' },
    });
    return rows.map((r) => ({
      id: r.id,
      deviceLabel: r.deviceLabel,
      createdAt: r.createdAt.toISOString(),
      lastUsedAt: r.lastUsedAt.toISOString(),
    }));
  }

  /** Remove one of the account's browsers (account page). */
  async removeDevice(
    endCustomerId: string,
    id: string,
  ): Promise<{ removed: true }> {
    const { count } = await this.prisma.guestPushSubscription.deleteMany({
      where: { id, endCustomerId },
    });
    if (count === 0) throw notFound();
    return { removed: true };
  }
}
