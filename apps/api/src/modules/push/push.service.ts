import { createHash } from 'node:crypto';
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import type { Queue } from 'bullmq';
import {
  PUSH_EVENTS,
  PUSH_EVENT_KEYS,
  PUSH_LIMITS,
  isPushEventKey,
  pushEventAllowedForRole,
  pushEventDefaultFor,
  pushEventEnabled,
  type PushBrowser,
  type PushChannel,
  type PushEventKey,
  type PushPlatform,
} from '@ocopus/domain';
import type {
  PushSubscription,
  PushSubscriptionBusiness,
} from '@prisma/client';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { encryptField } from 'src/lib/crypto';
import { PRODUCT_NAME } from 'src/lib/branding/brand';
import { primaryFrontendUrl } from 'src/lib/common/utils/frontend-url.util';
import { PushConfigService } from './config/push-config.service';
import { isAllowedWebPushEndpoint } from './config/push.config';
import { buildTestContent } from './push-payload';
import { staffLocale } from 'src/lib/i18n/locale';
import { PUSH_SEND_QUEUE, pushJobId, type PushSendJob } from './push-queues';
import type {
  PushAlertDto,
  PushBusinessPrefsDto,
  PushConfigResponseDto,
  PushDeviceDto,
  RemovePushAddressDto,
  UpdatePushBusinessPrefsDto,
  UpsertPushSubscriptionDto,
} from './dto';

/** Owner home's alerts window (native-apps-brief §2.2: 7 days). */
export const ALERTS_WINDOW_MS = 7 * 24 * 3_600_000;

/** Hex SHA-256 of an endpoint or token: lookup and uniqueness (D-B12). */
export function pushAddressHash(address: string): string {
  return createHash('sha256').update(address, 'utf8').digest('hex');
}

/** The business facts the prefs need, from `req.businessUser` and one read. */
export interface PushBusinessScope {
  businessId: string;
  userId: string;
  role: string;
  enabledFeatures: readonly string[];
}

type SubscriptionWithBusinesses = PushSubscription & {
  businesses: Pick<PushSubscriptionBusiness, 'restaurantId'>[];
};

function notFound(): NotFoundException {
  return new NotFoundException({
    code: 'PUSH_SUBSCRIPTION_NOT_FOUND',
    message: 'No such alert subscription on your account.',
  });
}

/**
 * Push subscriptions (user-scoped, PUSH-02) and per-business preferences
 * (business-scoped). Every query filters by the session's `userId`; the
 * business ones also by `restaurantId` (the route's `businessId`, membership
 * proven by `BusinessAccessGuard`).
 */
@Injectable()
export class PushService {
  private readonly logger = new Logger(PushService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly push: PushConfigService,
    @InjectQueue(PUSH_SEND_QUEUE)
    private readonly sendQueue: Queue<PushSendJob>,
  ) {}

  config(): PushConfigResponseDto {
    const channels = this.push.channels();
    return {
      enabled: this.push.enabled,
      vapidPublicKey: channels.webpush
        ? (this.push.config.vapid?.publicKey ?? null)
        : null,
      channels,
    };
  }

  private toDevice(row: SubscriptionWithBusinesses): PushDeviceDto {
    return {
      id: row.id,
      channel: row.channel as PushChannel,
      deviceLabel: row.deviceLabel,
      platform: row.platform as PushPlatform,
      browser: (row.browser as PushBrowser | null) ?? null,
      standalone: row.standalone,
      appVersion: row.appVersion,
      deviceId: row.deviceId,
      createdAt: row.createdAt,
      lastSuccessAt: row.lastSuccessAt,
      failureCount: row.failureCount,
      disabled: !!row.disabledAt,
      businessIds: row.businesses.map((b) => b.restaurantId),
    };
  }

  /**
   * Register or refresh this device (`PUT /push/subscriptions`). Upsert by
   * address hash. An address owned by another user is **transferred**: the
   * browser or app belongs to whoever is signed in on it now, and the old
   * owner's business rows are deleted so nothing of theirs is sent there.
   * At most 10 per user: the least recently reached one is evicted.
   */
  async upsert(
    userId: string,
    dto: UpsertPushSubscriptionDto,
    signedDeviceId: string | null,
  ): Promise<PushDeviceDto> {
    if (!this.push.isChannelOn(dto.channel)) {
      throw new ServiceUnavailableException({
        code: 'PUSH_CHANNEL_UNAVAILABLE',
        message: 'Alerts aren’t set up on this server for this kind of device.',
      });
    }

    let address: string;
    let secret: {
      endpoint: string | null;
      p256dh: string | null;
      auth: string | null;
      tokenCiphertext: string | null;
      browser: string | null;
    };
    if (dto.channel === 'webpush') {
      if (!dto.endpoint || !dto.keys || !dto.browser) {
        throw new BadRequestException(
          'A Web Push subscription needs endpoint, keys and browser.',
        );
      }
      if (!isAllowedWebPushEndpoint(dto.endpoint)) {
        throw new BadRequestException({
          code: 'PUSH_ENDPOINT_NOT_ALLOWED',
          message: 'This browser’s push service isn’t supported.',
        });
      }
      address = dto.endpoint;
      secret = {
        endpoint: encryptField(dto.endpoint),
        p256dh: dto.keys.p256dh,
        auth: encryptField(dto.keys.auth),
        tokenCiphertext: null,
        browser: dto.browser,
      };
    } else {
      if (!dto.token)
        throw new BadRequestException('A native subscription needs its token.');
      address = dto.token;
      secret = {
        endpoint: null,
        p256dh: null,
        auth: null,
        tokenCiphertext: encryptField(dto.token),
        browser: null,
      };
    }
    const addressHash = pushAddressHash(`${dto.channel}:${address}`);
    // Only the device that signed this request; a body value is a hint.
    const deviceId = dto.channel === 'webpush' ? null : signedDeviceId;
    const fields = {
      channel: dto.channel,
      ...secret,
      appVersion: dto.channel === 'webpush' ? null : (dto.appVersion ?? null),
      deviceId,
      expirationTime:
        dto.channel === 'webpush' && dto.expirationTime
          ? new Date(dto.expirationTime)
          : null,
      deviceLabel: dto.deviceLabel,
      platform: dto.platform,
      standalone: dto.channel === 'webpush' ? !!dto.standalone : true,
      // A re-registration is a fresh start for the failure counter.
      failureCount: 0,
      disabledAt: null,
    };

    // The browser's previous endpoint (pwa-brief §6.6/§6.7): the caller's row
    // for it moves to the new endpoint and keeps its business preferences.
    const previousHash =
      dto.channel === 'webpush' &&
      dto.previousEndpoint &&
      dto.previousEndpoint !== dto.endpoint
        ? pushAddressHash(`webpush:${dto.previousEndpoint}`)
        : null;

    const row = await this.prisma.$transaction(async (tx) => {
      let existing = await tx.pushSubscription.findUnique({
        where: { addressHash },
        select: { id: true, userId: true },
      });
      if (previousHash) {
        const previous = await tx.pushSubscription.findUnique({
          where: { addressHash: previousHash },
          select: { id: true, userId: true },
        });
        if (previous && previous.userId === userId) {
          if (existing) {
            // The new endpoint is already registered: the old row is dead.
            await tx.pushSubscription.deleteMany({
              where: { id: previous.id, userId },
            });
          } else {
            const { count } = await tx.pushSubscription.updateMany({
              where: { id: previous.id, userId },
              data: { addressHash },
            });
            if (count === 1) existing = previous;
          }
        }
      }
      if (existing && existing.userId !== userId) {
        // Transfer (pwa-brief §6.4): drop the previous owner's businesses.
        await tx.pushSubscriptionBusiness.deleteMany({
          where: { subscriptionId: existing.id },
        });
      }
      const saved = existing
        ? await tx.pushSubscription.update({
            where: { id: existing.id },
            data: { ...fields, userId },
          })
        : await tx.pushSubscription.create({
            data: { ...fields, userId, addressHash },
          });

      // The cap: evict the least recently reached beyond 10.
      const mine = await tx.pushSubscription.findMany({
        where: { userId },
        select: { id: true, lastSuccessAt: true, createdAt: true },
      });
      if (mine.length > PUSH_LIMITS.maxSubscriptionsPerUser) {
        const evict = mine
          .filter((s) => s.id !== saved.id)
          .sort(
            (a, b) =>
              (a.lastSuccessAt?.getTime() ?? 0) -
                (b.lastSuccessAt?.getTime() ?? 0) ||
              a.createdAt.getTime() - b.createdAt.getTime(),
          )
          .slice(0, mine.length - PUSH_LIMITS.maxSubscriptionsPerUser)
          .map((s) => s.id);
        await tx.pushSubscription.deleteMany({
          where: { userId, id: { in: evict } },
        });
      }
      return tx.pushSubscription.findUniqueOrThrow({
        where: { id: saved.id },
        include: { businesses: { select: { restaurantId: true } } },
      });
    });
    this.logger.log(`Push subscription ${row.id} registered (${row.channel})`);
    return this.toDevice(row);
  }

  async list(userId: string): Promise<PushDeviceDto[]> {
    const rows = await this.prisma.pushSubscription.findMany({
      where: { userId },
      include: { businesses: { select: { restaurantId: true } } },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map((r) => this.toDevice(r));
  }

  private async own(
    userId: string,
    id: string,
  ): Promise<SubscriptionWithBusinesses> {
    const row = await this.prisma.pushSubscription.findFirst({
      where: { id, userId },
      include: { businesses: { select: { restaurantId: true } } },
    });
    if (!row) throw notFound();
    return row;
  }

  /**
   * A shared till belongs to the business it is paired to: a member of two
   * businesses signing in on business X's counter can't turn business Y's
   * alerts on there (review M2). A revoked device takes no prefs either.
   */
  private async assertDeviceMayShow(
    scope: PushBusinessScope,
    subscriptionId: string,
  ): Promise<void> {
    const row = await this.prisma.pushSubscription.findFirst({
      where: { id: subscriptionId, userId: scope.userId },
      select: {
        device: { select: { kind: true, restaurantId: true, revokedAt: true } },
      },
    });
    const device = row?.device;
    if (!device) return;
    if (
      device.revokedAt ||
      (device.kind === 'shared' && device.restaurantId !== scope.businessId)
    ) {
      throw new ForbiddenException({
        code: 'PUSH_DEVICE_NOT_ALLOWED',
        message:
          'This device is paired to another business, so it can’t show this business’s alerts.',
      });
    }
  }

  async rename(
    userId: string,
    id: string,
    deviceLabel: string,
  ): Promise<PushDeviceDto> {
    await this.own(userId, id);
    await this.prisma.pushSubscription.updateMany({
      where: { id, userId },
      data: { deviceLabel },
    });
    return this.toDevice(await this.own(userId, id));
  }

  /** "Remove device" and sign-out (pwa-brief §6.9). */
  async remove(userId: string, id: string): Promise<void> {
    const { count } = await this.prisma.pushSubscription.deleteMany({
      where: { id, userId },
    });
    if (count === 0) throw notFound();
  }

  /** Sign-out when the client lost the id: by address, the caller's rows only. */
  async removeByAddress(
    userId: string,
    dto: RemovePushAddressDto,
  ): Promise<void> {
    const hashes: string[] = [];
    if (dto.endpoint) hashes.push(pushAddressHash(`webpush:${dto.endpoint}`));
    if (dto.token) {
      hashes.push(
        pushAddressHash(`fcm:${dto.token}`),
        pushAddressHash(`apns:${dto.token}`),
      );
    }
    if (!hashes.length)
      throw new BadRequestException('Send the endpoint or the token.');
    await this.prisma.pushSubscription.deleteMany({
      where: { userId, addressHash: { in: hashes } },
    });
  }

  /** `POST /push/subscriptions/:id/test`: no business data at all. */
  async test(userId: string, id: string): Promise<{ queued: boolean }> {
    const row = await this.own(userId, id);
    if (!this.push.isChannelOn(row.channel as PushChannel)) {
      throw new ServiceUnavailableException({
        code: 'PUSH_CHANNEL_UNAVAILABLE',
        message: 'Alerts aren’t set up on this server for this kind of device.',
      });
    }
    // No business here: the person's own language, else English.
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { preferences: true },
    });
    const content = buildTestContent(
      process.env.APP_NAME || PRODUCT_NAME,
      primaryFrontendUrl(),
      new Date(),
      staffLocale(user?.preferences),
    );
    await this.sendQueue.add(
      'send',
      { subscriptionId: row.id, userId, businessId: null, content },
      { jobId: pushJobId('test', row.id, content.sentAt) },
    );
    return { queued: true };
  }

  // ── Business-scoped preferences ─────────────────────────────────────────

  /** Events this member can receive here: their role, offered, feature on. */
  static offeredEvents(
    role: string,
    enabledFeatures: readonly string[],
  ): PushEventKey[] {
    return PUSH_EVENT_KEYS.filter((key) => {
      const info = PUSH_EVENTS[key];
      if (!info.produced) return false;
      if (!pushEventAllowedForRole(key, role)) return false;
      return !info.feature || enabledFeatures.includes(info.feature);
    });
  }

  private async timezoneOf(businessId: string): Promise<string> {
    const b = await this.prisma.restaurant.findUnique({
      where: { id: businessId },
      select: { timezone: true },
    });
    return b?.timezone || 'UTC';
  }

  private prefsDto(
    scope: PushBusinessScope,
    subscriptionId: string,
    row: PushSubscriptionBusiness | null,
    timezone: string,
  ): PushBusinessPrefsDto {
    const stored = (row?.events ?? {}) as Record<string, unknown>;
    return {
      businessId: scope.businessId,
      subscriptionId,
      enabled: row?.enabled ?? false,
      quietStart: row?.quietStart ?? null,
      quietEnd: row?.quietEnd ?? null,
      timezone,
      events: PushService.offeredEvents(scope.role, scope.enabledFeatures).map(
        (key) => ({
          key,
          id: PUSH_EVENTS[key].id,
          label: PUSH_EVENTS[key].label,
          description: PUSH_EVENTS[key].description,
          enabled: pushEventEnabled(key, scope.role, stored),
          default: pushEventDefaultFor(key, scope.role),
        }),
      ),
    };
  }

  async getPrefs(
    scope: PushBusinessScope,
    subscriptionId: string,
  ): Promise<PushBusinessPrefsDto> {
    await this.own(scope.userId, subscriptionId);
    const row = await this.prisma.pushSubscriptionBusiness.findFirst({
      where: {
        subscriptionId,
        restaurantId: scope.businessId,
        subscription: { userId: scope.userId },
      },
    });
    return this.prefsDto(
      scope,
      subscriptionId,
      row,
      await this.timezoneOf(scope.businessId),
    );
  }

  async putPrefs(
    scope: PushBusinessScope,
    subscriptionId: string,
    dto: UpdatePushBusinessPrefsDto,
  ): Promise<PushBusinessPrefsDto> {
    await this.own(scope.userId, subscriptionId);
    await this.assertDeviceMayShow(scope, subscriptionId);
    const offered = new Set(
      PushService.offeredEvents(scope.role, scope.enabledFeatures),
    );
    const refused = Object.entries(dto.events ?? {}).filter(
      ([key, value]) =>
        !isPushEventKey(key) || !offered.has(key) || typeof value !== 'boolean',
    );
    if (refused.length) {
      throw new BadRequestException({
        code: 'PUSH_EVENT_NOT_ALLOWED',
        message: 'Some of these alerts aren’t available to you here.',
        details: { events: refused.map(([k]) => k) },
      });
    }
    const quietStart = dto.quietStart ?? null;
    const quietEnd = dto.quietEnd ?? null;
    if ((quietStart === null) !== (quietEnd === null)) {
      throw new BadRequestException(
        'Quiet hours need both a start and an end.',
      );
    }
    const events = Object.fromEntries(
      Object.entries(dto.events ?? {}).filter(([k]) => isPushEventKey(k)),
    ) as Record<string, boolean>;
    const row = await this.prisma.pushSubscriptionBusiness.upsert({
      where: {
        subscriptionId_restaurantId: {
          subscriptionId,
          restaurantId: scope.businessId,
        },
      },
      create: {
        subscriptionId,
        restaurantId: scope.businessId,
        enabled: dto.enabled,
        events,
        quietStart,
        quietEnd,
      },
      update: { enabled: dto.enabled, events, quietStart, quietEnd },
    });
    return this.prefsDto(
      scope,
      subscriptionId,
      row,
      await this.timezoneOf(scope.businessId),
    );
  }

  /** Turn this business off on this device. */
  async deletePrefs(
    scope: PushBusinessScope,
    subscriptionId: string,
  ): Promise<void> {
    await this.own(scope.userId, subscriptionId);
    await this.prisma.pushSubscriptionBusiness.deleteMany({
      where: {
        subscriptionId,
        restaurantId: scope.businessId,
        subscription: { userId: scope.userId },
      },
    });
  }

  /**
   * The caller's own pushes from this business over the last seven days
   * (native-apps-brief §2.2: "a 7-day list of the user's own pushes"), from
   * the fan-out rows in `notification_logs` that list them as a recipient.
   * Bodies are the lock-screen text, which never carries money or PII.
   */
  async listAlerts(
    businessId: string,
    userId: string,
    now: Date = new Date(),
  ): Promise<{ alerts: PushAlertDto[]; since: Date }> {
    const since = new Date(now.getTime() - ALERTS_WINDOW_MS);
    const rows = await this.prisma.notificationLog.findMany({
      where: {
        restaurantId: businessId,
        type: 'push',
        createdAt: { gte: since },
        metadata: { path: ['userIds'], array_contains: [userId] },
      },
      orderBy: { createdAt: 'desc' },
      take: 50,
      select: {
        id: true,
        subject: true,
        body: true,
        metadata: true,
        createdAt: true,
      },
    });
    const alerts: PushAlertDto[] = [];
    for (const r of rows) {
      const meta = (r.metadata ?? {}) as Record<string, unknown>;
      const event = typeof meta.event === 'string' ? meta.event : '';
      if (!isPushEventKey(event)) continue;
      const path =
        typeof meta.path === 'string' &&
        meta.path.startsWith('/') &&
        !meta.path.startsWith('//')
          ? meta.path
          : null;
      alerts.push({
        id: r.id,
        event,
        eventId: PUSH_EVENTS[event].id,
        title: r.subject ?? PUSH_EVENTS[event].label,
        body: r.body,
        path,
        createdAt: r.createdAt,
      });
    }
    return { alerts, since };
  }
}
