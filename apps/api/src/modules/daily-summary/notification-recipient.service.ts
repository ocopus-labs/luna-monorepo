import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash, createHmac, randomInt, timingSafeEqual } from 'crypto';
import {
  DAILY_SUMMARY_EMAIL_NOTICE_VERSION,
  DAILY_SUMMARY_LIMITS,
  DAILY_SUMMARY_NOTICE_VERSION,
  DAILY_SUMMARY_RECIPIENT_CAPS,
  DAILY_SUMMARY_RECIPIENT_ROLES,
  WHATSAPP_TEMPLATES,
  canReceiveDailySummary,
  dailySummarySettingsOf,
  featureGranted,
  type DailySummaryDeliveryStatus,
  type FeatureTier,
  type NotificationChannel,
  type NotificationRecipientStatus,
} from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { MailService } from 'src/modules/mail/mail.service';
import { resolveEntitlement } from 'src/lib/billing';
import { decryptField, encryptField } from 'src/lib/crypto';
import { maskEmail } from 'src/lib/common/utils/pii-mask';
import { resolveBusinessMembership } from 'src/lib/common/utils/business-membership.util';
import {
  WhatsappProvider,
  maskRecipientAddress,
  normalizeRecipientEmail,
  normalizeWhatsappNumber,
  notificationAddressHash,
  readWhatsappConfig,
} from 'src/lib/whatsapp';
import type {
  AccountSummarySubscriptionDto,
  CreateNotificationRecipientDto,
  EligibleRecipientMemberDto,
  NotificationRecipientViewDto,
  NotificationRecipientsResponseDto,
} from './dto/daily-summary.dto';

const HOUR_MS = 60 * 60_000;

export interface RecipientActor {
  userId: string;
  role: string | null | undefined;
  tier: FeatureTier;
  ipAddress?: string;
  userAgent?: string;
}

type RecipientRow = Prisma.NotificationRecipientGetPayload<{
  include: {
    user: { select: { name: true; email: true } };
    deliveries: true;
  };
}>;

/** The keyed hash of a 6-digit code, bound to its recipient. */
function codeHash(recipientId: string, code: string): string {
  const value = `recipient-code:${recipientId}:${code}`;
  const key = process.env.BLIND_INDEX_KEY;
  if (key && key.length >= 32) {
    return createHmac('sha256', key).update(value).digest('hex');
  }
  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      'BLIND_INDEX_KEY is not configured; refusing to hash codes',
    );
  }
  return createHash('sha256').update(value).digest('hex');
}

function sameHash(a: string, b: string): boolean {
  const x = Buffer.from(a, 'hex');
  const y = Buffer.from(b, 'hex');
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y);
}

const newCode = () => String(randomInt(0, 1_000_000)).padStart(6, '0');

/**
 * Who receives the daily summary (§1.7, WA-03). Recipients are members with
 * MANAGER and above or ACCOUNTANT (D-WA-3, never STAFF); a WhatsApp number
 * is proven by a 6-digit code sent with the `recipient_verify_v1`
 * authentication template (10 min, 5 tries, 3 sends an hour), which also
 * records the opt-in with the notice version. Email recipients use the
 * member's own account email. The plan caps active plus waiting recipients
 * (2/5/10, D-WA-2); at most 5 wait for a code.
 *
 * Addresses are encrypted at rest and masked in every response and log;
 * a code is never stored, only its keyed hash.
 */
@Injectable()
export class NotificationRecipientService {
  private readonly logger = new Logger(NotificationRecipientService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly whatsapp: WhatsappProvider,
    private readonly mail: MailService,
  ) {}

  // ── Reads ─────────────────────────────────────────────────────────────

  async list(
    restaurantId: string,
    actor: Pick<RecipientActor, 'userId' | 'tier'>,
  ): Promise<NotificationRecipientsResponseDto> {
    const rows = await this.prisma.notificationRecipient.findMany({
      where: { restaurantId },
      include: {
        user: { select: { name: true, email: true } },
        deliveries: { orderBy: { createdAt: 'desc' }, take: 1 },
      },
      orderBy: { createdAt: 'asc' },
    });
    const roles = await this.memberRoles(
      restaurantId,
      rows.map((r) => r.userId),
    );
    const adders = await this.adderNames(rows);
    return {
      recipients: rows.map((r) =>
        this.view(r, roles.get(r.userId) ?? null, actor.userId, adders),
      ),
      used: rows.filter((r) => r.status !== 'stopped').length,
      cap:
        DAILY_SUMMARY_RECIPIENT_CAPS[actor.tier] ??
        DAILY_SUMMARY_RECIPIENT_CAPS.FREE,
    };
  }

  /** Members the picker may offer: MANAGER and above, and ACCOUNTANT. */
  async eligibleMembers(
    restaurantId: string,
    callerId: string,
  ): Promise<EligibleRecipientMemberDto[]> {
    const members = await this.prisma.businessUser.findMany({
      where: {
        restaurantId,
        status: 'active',
        role: { in: [...DAILY_SUMMARY_RECIPIENT_ROLES] },
      },
      select: {
        userId: true,
        role: true,
        user: { select: { name: true, email: true } },
      },
      orderBy: { joinedAt: 'asc' },
      take: 200,
    });
    return members
      .filter((m) => canReceiveDailySummary(m.role))
      .map((m) => ({
        userId: m.userId,
        name: m.user.name?.trim() || maskEmail(m.user.email),
        role: m.role,
        maskedEmail: maskEmail(m.user.email),
        isSelf: m.userId === callerId,
      }));
  }

  // ── Add, verify, resend, remove ───────────────────────────────────────

  async create(
    restaurantId: string,
    dto: CreateNotificationRecipientDto,
    actor: RecipientActor,
  ): Promise<NotificationRecipientViewDto> {
    const membership = await resolveBusinessMembership(
      this.prisma,
      dto.userId,
      restaurantId,
    );
    if (!membership || !canReceiveDailySummary(membership.role)) {
      throw new ForbiddenException({
        code: 'RECIPIENT_ROLE_NOT_ALLOWED',
        message:
          'Only owners, managers and the accountant can receive the daily summary. It carries sales figures.',
      });
    }
    const user = await this.prisma.user.findUnique({
      where: { id: dto.userId },
      select: { email: true },
    });
    if (!user) throw new NotFoundException('Member not found');

    // Someone else's WhatsApp: ask them. Only the member, signed in as
    // themselves, adds and verifies their own number (Account ›
    // Notifications), so a number can't be filed under a member who never
    // saw the code.
    if (dto.channel === 'whatsapp' && dto.userId !== actor.userId) {
      this.assertWhatsappPlan(actor.tier);
      this.assertWhatsappAvailable();
      return this.invite(restaurantId, dto.userId, user.email, actor);
    }

    let address: string;
    if (dto.channel === 'whatsapp') {
      if (!featureGranted(actor.tier, 'daily-summary')) {
        throw new ForbiddenException({
          code: 'FEATURE_NOT_IN_PLAN',
          feature: 'daily-summary',
          requiredTier: 'STARTER',
          details: { feature: 'daily-summary', requiredTier: 'STARTER' },
          message:
            'WhatsApp summaries are on Starter and up. Add an email recipient instead.',
        });
      }
      this.assertWhatsappAvailable();
      const e164 = normalizeWhatsappNumber(dto.address);
      if (!e164) {
        throw new BadRequestException({
          code: 'RECIPIENT_PHONE_INVALID',
          message: 'Enter a valid WhatsApp number with its country code.',
        });
      }
      address = e164;
    } else {
      address = normalizeRecipientEmail(user.email);
    }
    const hash = notificationAddressHash(dto.channel, address);
    const cap =
      DAILY_SUMMARY_RECIPIENT_CAPS[actor.tier] ??
      DAILY_SUMMARY_RECIPIENT_CAPS.FREE;
    const now = new Date();
    const whatsapp = dto.channel === 'whatsapp';

    const { id, created, code } = await this.prisma
      .$transaction(async (tx) => {
        // Serialise adds per business so the cap can't be raced past.
        await tx.$queryRawUnsafe(
          'SELECT id FROM "restaurants" WHERE id = $1 FOR UPDATE',
          restaurantId,
        );
        const existing = await tx.notificationRecipient.findUnique({
          where: {
            restaurantId_channel_addressHash: {
              restaurantId,
              channel: dto.channel,
              addressHash: hash,
            },
          },
          select: { id: true, status: true },
        });
        if (existing && existing.status !== 'stopped') {
          throw new ConflictException({
            code: 'RECIPIENT_EXISTS',
            message: whatsapp
              ? 'That number already gets the daily summary for this business.'
              : 'That member already gets the daily summary by email.',
          });
        }
        // Only the member can turn their own stopped email back on: an
        // admin can't override their Stop (a WhatsApp number needs a new
        // code, which its holder has to read out).
        if (
          existing &&
          existing.status === 'stopped' &&
          !whatsapp &&
          dto.userId !== actor.userId
        ) {
          throw new ConflictException({
            code: 'RECIPIENT_STOPPED',
            message:
              'They stopped the summary by email. Only they can turn it back on, by adding themselves.',
          });
        }
        const [used, pending] = await Promise.all([
          tx.notificationRecipient.count({
            where: {
              restaurantId,
              status: { in: ['invited', 'pending', 'active'] },
            },
          }),
          tx.notificationRecipient.count({
            where: { restaurantId, status: 'pending' },
          }),
        ]);
        if (used >= cap) {
          throw new ConflictException({
            code: 'RECIPIENT_LIMIT_REACHED',
            details: { limit: cap, kind: 'plan', tier: actor.tier },
            message: `This plan includes ${cap} summary recipient${cap === 1 ? '' : 's'}. Remove one to add another.`,
          });
        }
        if (whatsapp && pending >= DAILY_SUMMARY_LIMITS.pendingMax) {
          throw new ConflictException({
            code: 'RECIPIENT_LIMIT_REACHED',
            details: {
              limit: DAILY_SUMMARY_LIMITS.pendingMax,
              kind: 'pending',
              tier: actor.tier,
            },
            message:
              'Five numbers are waiting for their code. Verify or remove one first.',
          });
        }
        const data = {
          userId: dto.userId,
          addressEnc: encryptField(address),
          addressLast4: whatsapp ? address.replace(/\D/g, '').slice(-4) : '',
          status: (whatsapp
            ? 'pending'
            : 'active') as NotificationRecipientStatus,
          verifiedAt: whatsapp ? null : now,
          optInAt: whatsapp ? null : now,
          noticeVersion: whatsapp ? null : DAILY_SUMMARY_EMAIL_NOTICE_VERSION,
          stoppedAt: null,
          stoppedVia: null,
          codeHash: null as string | null,
          codeExpiresAt: whatsapp
            ? new Date(now.getTime() + DAILY_SUMMARY_LIMITS.codeTtlMs)
            : null,
          codeAttempts: 0,
          codeSends: whatsapp ? 1 : 0,
          codeWindowStartedAt: whatsapp ? now : null,
          createdById: actor.userId,
        };
        const row = existing
          ? await tx.notificationRecipient.update({
              where: { id: existing.id },
              data,
              select: { id: true },
            })
          : await tx.notificationRecipient.create({
              data: {
                ...data,
                restaurantId,
                channel: dto.channel,
                addressHash: hash,
              },
              select: { id: true },
            });
        const code = whatsapp ? newCode() : null;
        if (code) {
          await tx.notificationRecipient.update({
            where: { id: row.id },
            data: { codeHash: codeHash(row.id, code) },
          });
        }
        await tx.auditLog.create({
          data: {
            restaurantId,
            userId: actor.userId,
            action: 'notifications.recipient_added',
            resource: 'notification_recipient',
            resourceId: row.id,
            // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion -- Prisma JSON input
            details: { channel: dto.channel, memberId: dto.userId } as object,
            ipAddress: actor.ipAddress,
            userAgent: actor.userAgent,
          },
        });
        return { id: row.id, created: !existing, code };
      })
      .catch((err: unknown) => {
        if (
          err instanceof Prisma.PrismaClientKnownRequestError &&
          err.code === 'P2002'
        ) {
          throw new ConflictException({
            code: 'RECIPIENT_EXISTS',
            message:
              'That address already gets the daily summary for this business.',
          });
        }
        throw err;
      });

    if (code) {
      const sent = await this.sendCode(address, code);
      if (!sent.ok) {
        // Nothing reached the number: undo the add so it doesn't hold a slot.
        if (created) {
          await this.prisma.notificationRecipient.deleteMany({
            where: { id, restaurantId },
          });
        } else {
          await this.prisma.notificationRecipient.updateMany({
            where: { id, restaurantId },
            data: { status: 'stopped', codeHash: null, codeExpiresAt: null },
          });
        }
        throw this.sendFailed(sent.reason);
      }
    }
    return this.viewById(restaurantId, id, actor.userId);
  }

  async verify(
    restaurantId: string,
    recipientId: string,
    code: string,
    actor: RecipientActor,
  ): Promise<NotificationRecipientViewDto> {
    const r = await this.prisma.notificationRecipient.findFirst({
      where: { id: recipientId, restaurantId },
    });
    if (!r) throw this.notFound();
    if (r.userId !== actor.userId) throw this.selfOnly();
    if (r.status === 'active')
      return this.viewById(restaurantId, r.id, actor.userId);
    if (r.status === 'stopped') throw this.stopped();
    const now = new Date();
    if (
      !r.codeHash ||
      !r.codeExpiresAt ||
      r.codeExpiresAt <= now ||
      r.codeAttempts >= DAILY_SUMMARY_LIMITS.codeMaxAttempts
    ) {
      throw new BadRequestException({
        code: 'RECIPIENT_CODE_EXPIRED',
        message: 'This code has expired. Send a new one.',
      });
    }
    if (!sameHash(r.codeHash, codeHash(r.id, code))) {
      const attempts = r.codeAttempts + 1;
      await this.prisma.notificationRecipient.updateMany({
        where: { id: r.id, restaurantId, codeHash: r.codeHash },
        data: { codeAttempts: { increment: 1 } },
      });
      const attemptsLeft = Math.max(
        0,
        DAILY_SUMMARY_LIMITS.codeMaxAttempts - attempts,
      );
      if (attemptsLeft === 0) {
        throw new BadRequestException({
          code: 'RECIPIENT_CODE_EXPIRED',
          message: 'That was the last try. Send a new code.',
        });
      }
      throw new BadRequestException({
        code: 'RECIPIENT_CODE_INVALID',
        details: { attemptsLeft },
        message: `That code isn't right. ${attemptsLeft} ${attemptsLeft === 1 ? 'try' : 'tries'} left.`,
      });
    }
    // The member must still be allowed money figures when they opt in.
    const membership = await resolveBusinessMembership(
      this.prisma,
      r.userId,
      restaurantId,
    );
    if (!membership || !canReceiveDailySummary(membership.role)) {
      throw new ForbiddenException({
        code: 'RECIPIENT_ROLE_NOT_ALLOWED',
        message: 'This member can no longer receive the daily summary.',
      });
    }
    const done = await this.prisma.notificationRecipient.updateMany({
      where: {
        id: r.id,
        restaurantId,
        status: 'pending',
        codeHash: r.codeHash,
      },
      data: {
        status: 'active',
        verifiedAt: now,
        optInAt: now,
        noticeVersion: DAILY_SUMMARY_NOTICE_VERSION,
        codeHash: null,
        codeExpiresAt: null,
        codeAttempts: 0,
      },
    });
    if (done.count === 1) {
      await this.prisma.auditLog.create({
        data: {
          restaurantId,
          userId: actor.userId,
          action: 'notifications.recipient_verified',
          resource: 'notification_recipient',
          resourceId: r.id,
          // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion -- Prisma JSON input
          details: {
            channel: r.channel,
            noticeVersion: DAILY_SUMMARY_NOTICE_VERSION,
          } as object,
          ipAddress: actor.ipAddress,
          userAgent: actor.userAgent,
        },
      });
    }
    return this.viewById(restaurantId, r.id, actor.userId);
  }

  async resend(
    restaurantId: string,
    recipientId: string,
    actor: RecipientActor,
  ): Promise<NotificationRecipientViewDto> {
    const r = await this.prisma.notificationRecipient.findFirst({
      where: { id: recipientId, restaurantId },
    });
    if (!r) throw this.notFound();
    if (r.userId !== actor.userId) throw this.selfOnly();
    if (r.status === 'stopped') throw this.stopped();
    if (r.channel !== 'whatsapp' || r.status !== 'pending') {
      throw new ConflictException({
        code: 'RECIPIENT_EXISTS',
        message: 'This recipient is already verified.',
      });
    }
    if (!featureGranted(actor.tier, 'daily-summary')) {
      throw new ForbiddenException({
        code: 'FEATURE_NOT_IN_PLAN',
        feature: 'daily-summary',
        requiredTier: 'STARTER',
        details: { feature: 'daily-summary', requiredTier: 'STARTER' },
        message: 'WhatsApp summaries are on Starter and up.',
      });
    }
    this.assertWhatsappAvailable();
    const now = new Date();
    const windowOpen =
      !!r.codeWindowStartedAt &&
      now.getTime() - r.codeWindowStartedAt.getTime() < HOUR_MS;
    const sends = windowOpen ? r.codeSends : 0;
    if (sends >= DAILY_SUMMARY_LIMITS.codeSendsPerHour) {
      const retryAfter = Math.ceil(
        (r.codeWindowStartedAt.getTime() + HOUR_MS - now.getTime()) / 1000,
      );
      throw new HttpException(
        {
          code: 'RECIPIENT_RESEND_LIMIT',
          retryAfter,
          message: 'Three codes were sent in the last hour. Try again later.',
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    const code = newCode();
    const claimed = await this.prisma.notificationRecipient.updateMany({
      where: {
        id: r.id,
        restaurantId,
        status: 'pending',
        codeSends: r.codeSends,
      },
      data: {
        codeHash: codeHash(r.id, code),
        codeExpiresAt: new Date(now.getTime() + DAILY_SUMMARY_LIMITS.codeTtlMs),
        codeAttempts: 0,
        codeSends: sends + 1,
        codeWindowStartedAt: windowOpen ? r.codeWindowStartedAt : now,
      },
    });
    if (claimed.count !== 1) {
      throw new HttpException(
        {
          code: 'RECIPIENT_RESEND_LIMIT',
          retryAfter: 5,
          message: 'A code was just sent. Wait a moment.',
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    const sent = await this.sendCode(decryptField(r.addressEnc), code);
    if (!sent.ok) throw this.sendFailed(sent.reason);
    return this.viewById(restaurantId, r.id, actor.userId);
  }

  async remove(
    restaurantId: string,
    recipientId: string,
    actor: RecipientActor,
  ): Promise<void> {
    const r = await this.prisma.notificationRecipient.findFirst({
      where: { id: recipientId, restaurantId },
      select: { id: true, channel: true },
    });
    if (!r) throw this.notFound();
    await this.prisma.$transaction([
      this.prisma.notificationRecipient.deleteMany({
        where: { id: r.id, restaurantId },
      }),
      this.prisma.auditLog.create({
        data: {
          restaurantId,
          userId: actor.userId,
          action: 'notifications.recipient_removed',
          resource: 'notification_recipient',
          resourceId: r.id,
          // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion -- Prisma JSON input
          details: { channel: r.channel } as object,
          ipAddress: actor.ipAddress,
          userAgent: actor.userAgent,
        },
      }),
    ]);
  }

  // ── Account › Notifications (the recipient themselves) ────────────────

  async listMine(userId: string): Promise<AccountSummarySubscriptionDto[]> {
    const rows = await this.prisma.notificationRecipient.findMany({
      where: {
        userId,
        status: { in: ['invited', 'pending', 'active', 'stopped'] },
      },
      include: {
        restaurant: {
          select: {
            id: true,
            name: true,
            timezone: true,
            settings: true,
            status: true,
          },
        },
      },
      orderBy: { createdAt: 'asc' },
      take: 100,
    });
    return rows
      .filter((r) => r.restaurant.status !== 'deleted')
      .map((r) => {
        const s = dailySummarySettingsOf(r.restaurant.settings);
        return {
          recipientId: r.id,
          businessId: r.restaurant.id,
          businessName: r.restaurant.name,
          channel: r.channel as NotificationChannel,
          maskedAddress: r.addressEnc
            ? maskRecipientAddress(
                r.channel as NotificationChannel,
                decryptField(r.addressEnc),
              )
            : '',
          status: r.status as NotificationRecipientStatus,
          summaryEnabled: s.enabled,
          sendAt: s.sendAt,
          timeZone: r.restaurant.timezone,
        };
      });
  }

  /** The recipient stops their own summary (the same `stopped` state as STOP). */
  async stopMine(
    userId: string,
    recipientId: string,
  ): Promise<AccountSummarySubscriptionDto> {
    const r = await this.prisma.notificationRecipient.findFirst({
      where: { id: recipientId, userId },
      select: { id: true, restaurantId: true, status: true, channel: true },
    });
    if (!r) throw this.notFound();
    if (r.status !== 'stopped') {
      await this.prisma.notificationRecipient.updateMany({
        where: { id: r.id, userId },
        data: {
          status: 'stopped',
          stoppedAt: new Date(),
          stoppedVia: 'account',
          codeHash: null,
        },
      });
      await this.prisma.auditLog.create({
        data: {
          restaurantId: r.restaurantId,
          userId,
          action: 'notifications.recipient_stopped',
          resource: 'notification_recipient',
          resourceId: r.id,
          // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion -- Prisma JSON input
          details: { channel: r.channel, via: 'account' } as object,
        },
      });
    }
    const mine = await this.listMine(userId);
    const row = mine.find((m) => m.recipientId === r.id);
    if (!row) throw this.notFound();
    return row;
  }

  // ── Helpers ───────────────────────────────────────────────────────────

  /** Current roles of these users in the business (direct membership). */
  private async memberRoles(
    restaurantId: string,
    userIds: string[],
  ): Promise<Map<string, string>> {
    if (userIds.length === 0) return new Map();
    const rows = await this.prisma.businessUser.findMany({
      where: {
        restaurantId,
        userId: { in: [...new Set(userIds)] },
        status: 'active',
      },
      select: { userId: true, role: true },
    });
    return new Map(rows.map((r) => [r.userId, r.role]));
  }

  private async viewById(
    restaurantId: string,
    id: string,
    callerId: string,
  ): Promise<NotificationRecipientViewDto> {
    const row = await this.prisma.notificationRecipient.findFirst({
      where: { id, restaurantId },
      include: {
        user: { select: { name: true, email: true } },
        deliveries: { orderBy: { createdAt: 'desc' }, take: 1 },
      },
    });
    if (!row) throw this.notFound();
    const roles = await this.memberRoles(restaurantId, [row.userId]);
    const adders = await this.adderNames([row]);
    return this.view(row, roles.get(row.userId) ?? null, callerId, adders);
  }

  /**
   * Who added each recipient filed under someone else. A number is proven by
   * its code, not tied to the member, so the list says who added it (the
   * owner sees every recipient, R4).
   */
  private async adderNames(
    rows: { userId: string; createdById: string }[],
  ): Promise<Map<string, string>> {
    const ids = [
      ...new Set(
        rows
          .filter((r) => r.createdById !== r.userId)
          .map((r) => r.createdById),
      ),
    ];
    if (ids.length === 0) return new Map();
    const users = await this.prisma.user.findMany({
      where: { id: { in: ids } },
      select: { id: true, name: true, email: true },
    });
    return new Map(
      users.map((u) => [u.id, u.name?.trim() || maskEmail(u.email)]),
    );
  }

  private view(
    r: RecipientRow,
    role: string | null,
    callerId: string,
    adders: Map<string, string> = new Map(),
  ): NotificationRecipientViewDto {
    const channel = r.channel as NotificationChannel;
    const last = r.deliveries[0];
    return {
      id: r.id,
      userId: r.userId,
      name: r.user.name?.trim() || maskEmail(r.user.email),
      role,
      roleAllowed: canReceiveDailySummary(role),
      channel,
      maskedAddress: r.addressEnc
        ? maskRecipientAddress(channel, decryptField(r.addressEnc))
        : '',
      status: r.status as NotificationRecipientStatus,
      codeExpiresAt:
        r.status === 'pending'
          ? (r.codeExpiresAt?.toISOString() ?? null)
          : null,
      verifiedAt: r.verifiedAt?.toISOString() ?? null,
      stoppedAt: r.stoppedAt?.toISOString() ?? null,
      lastDelivery: last
        ? {
            status: last.status as DailySummaryDeliveryStatus,
            businessDay: last.businessDay.toISOString().slice(0, 10),
            channel: last.channel as NotificationChannel,
            reason: last.error,
            at: (last.sentAt ?? last.updatedAt).toISOString(),
          }
        : null,
      isSelf: r.userId === callerId,
      addedBy:
        r.createdById !== r.userId
          ? r.createdById === callerId
            ? 'you'
            : (adders.get(r.createdById) ?? null)
          : null,
    };
  }

  private sendCode(to: string, code: string) {
    return this.whatsapp.sendTemplate({
      to,
      template: WHATSAPP_TEMPLATES.verify.name,
      language: WHATSAPP_TEMPLATES.verify.language,
      bodyParams: [code],
      // The authentication template's copy-code button carries the code too.
      buttons: [{ index: 0, subType: 'url', text: code }],
    });
  }

  private assertWhatsappAvailable(): void {
    if (!this.whatsapp.enabled) {
      throw new ServiceUnavailableException({
        code: 'WHATSAPP_UNAVAILABLE',
        message:
          "WhatsApp isn't set up on this server yet. Add an email recipient instead.",
      });
    }
  }

  private sendFailed(reason: string): HttpException {
    this.logger.warn(`Verification code not sent: ${reason}`);
    return new BadGatewayException({
      code: 'WHATSAPP_SEND_FAILED',
      details: { reason },
      message:
        reason === 'invalid_recipient'
          ? "WhatsApp couldn't deliver to that number. Check it's on WhatsApp and try again."
          : "WhatsApp didn't take the message. Try again in a few minutes.",
    });
  }

  private assertWhatsappPlan(tier: FeatureTier): void {
    if (!featureGranted(tier, 'daily-summary')) {
      throw new ForbiddenException({
        code: 'FEATURE_NOT_IN_PLAN',
        feature: 'daily-summary',
        requiredTier: 'STARTER',
        details: { feature: 'daily-summary', requiredTier: 'STARTER' },
        message:
          'WhatsApp summaries are on Starter and up. Add an email recipient instead.',
      });
    }
  }

  private selfOnly(): ForbiddenException {
    return new ForbiddenException({
      code: 'RECIPIENT_VERIFY_SELF_ONLY',
      message:
        'Only they can confirm their number, from Account › Notifications when signed in as themselves.',
    });
  }

  /**
   * Ask a member to receive the summary on WhatsApp: an `invited` row with
   * no number, an email prompt, and a row in their Account › Notifications.
   */
  private async invite(
    restaurantId: string,
    userId: string,
    email: string,
    actor: RecipientActor,
  ): Promise<NotificationRecipientViewDto> {
    const cap =
      DAILY_SUMMARY_RECIPIENT_CAPS[actor.tier] ??
      DAILY_SUMMARY_RECIPIENT_CAPS.FREE;
    const { id, businessName } = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRawUnsafe(
        'SELECT id FROM "restaurants" WHERE id = $1 FOR UPDATE',
        restaurantId,
      );
      const existing = await tx.notificationRecipient.findFirst({
        where: {
          restaurantId,
          userId,
          channel: 'whatsapp',
          status: { in: ['invited', 'pending', 'active'] },
        },
        select: { id: true },
      });
      if (existing) {
        throw new ConflictException({
          code: 'RECIPIENT_EXISTS',
          message:
            'They already get, or were asked to get, the summary on WhatsApp.',
        });
      }
      const used = await tx.notificationRecipient.count({
        where: {
          restaurantId,
          status: { in: ['invited', 'pending', 'active'] },
        },
      });
      if (used >= cap) {
        throw new ConflictException({
          code: 'RECIPIENT_LIMIT_REACHED',
          details: { limit: cap, kind: 'plan', tier: actor.tier },
          message: `This plan includes ${cap} summary recipient${cap === 1 ? '' : 's'}. Remove one to add another.`,
        });
      }
      const row = await tx.notificationRecipient.create({
        data: {
          restaurantId,
          userId,
          channel: 'whatsapp',
          status: 'invited',
          createdById: actor.userId,
        },
        select: { id: true, restaurant: { select: { name: true } } },
      });
      await tx.auditLog.create({
        data: {
          restaurantId,
          userId: actor.userId,
          action: 'notifications.recipient_invited',
          resource: 'notification_recipient',
          resourceId: row.id,
          // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion -- Prisma JSON input
          details: { channel: 'whatsapp', memberId: userId } as object,
          ipAddress: actor.ipAddress,
          userAgent: actor.userAgent,
        },
      });
      return { id: row.id, businessName: row.restaurant.name };
    });
    const origin = readWhatsappConfig().dashboardUrl;
    await this.mail
      .sendNotification(email, {
        userName: '',
        title: `Get ${businessName}'s daily summary on WhatsApp`,
        message: `You were asked to receive ${businessName}'s daily summary on WhatsApp: yesterday's sales, orders and stock each morning. Add your number and confirm it with the code we send you. Only you can do this, signed in to your account.`,
        actionUrl: `${origin}/dashboard/notifications`,
        actionText: 'Add my number',
        type: 'info',
      })
      .catch((err: unknown) =>
        this.logger.warn(
          `Summary invite email not sent: ${err instanceof Error ? err.message.split('\n')[0] : 'unknown'}`,
        ),
      );
    return this.viewById(restaurantId, id, actor.userId);
  }

  /** Account: the member adds (or changes) their own number and gets a code. */
  async addMyNumber(
    userId: string,
    recipientId: string,
    input: string | undefined,
  ): Promise<AccountSummarySubscriptionDto> {
    const r = await this.prisma.notificationRecipient.findFirst({
      where: { id: recipientId, userId, channel: 'whatsapp' },
    });
    if (!r) throw this.notFound();
    if (r.status === 'active') {
      throw new ConflictException({
        code: 'RECIPIENT_EXISTS',
        message:
          'Your number is already confirmed. Stop it first to change it.',
      });
    }
    const { tier } = await resolveEntitlement(this.prisma, r.restaurantId);
    this.assertWhatsappPlan(tier);
    this.assertWhatsappAvailable();
    const membership = await resolveBusinessMembership(
      this.prisma,
      userId,
      r.restaurantId,
    );
    if (!membership || !canReceiveDailySummary(membership.role)) {
      throw new ForbiddenException({
        code: 'RECIPIENT_ROLE_NOT_ALLOWED',
        message:
          'Your role in this business no longer receives the daily summary.',
      });
    }
    const e164 = normalizeWhatsappNumber(input);
    if (!e164) {
      throw new BadRequestException({
        code: 'RECIPIENT_PHONE_INVALID',
        message: 'Enter a valid WhatsApp number with its country code.',
      });
    }
    const hash = notificationAddressHash('whatsapp', e164);
    const now = new Date();
    const code = newCode();
    await this.prisma.$transaction(async (tx) => {
      const clash = await tx.notificationRecipient.findFirst({
        where: {
          restaurantId: r.restaurantId,
          channel: 'whatsapp',
          addressHash: hash,
          NOT: { id: r.id },
        },
        select: { id: true, status: true },
      });
      if (clash && clash.status !== 'stopped') {
        throw new ConflictException({
          code: 'RECIPIENT_EXISTS',
          message:
            'That number already gets the daily summary for this business.',
        });
      }
      if (clash) {
        await tx.notificationRecipient.deleteMany({
          where: { id: clash.id, restaurantId: r.restaurantId },
        });
      }
      await tx.notificationRecipient.updateMany({
        where: { id: r.id, userId },
        data: {
          addressEnc: encryptField(e164),
          addressHash: hash,
          addressLast4: e164.replace(/\D/g, '').slice(-4),
          status: 'pending',
          stoppedAt: null,
          stoppedVia: null,
          codeHash: codeHash(r.id, code),
          codeExpiresAt: new Date(
            now.getTime() + DAILY_SUMMARY_LIMITS.codeTtlMs,
          ),
          codeAttempts: 0,
          codeSends: 1,
          codeWindowStartedAt: now,
        },
      });
    });
    const sent = await this.sendCode(e164, code);
    if (!sent.ok) {
      await this.prisma.notificationRecipient.updateMany({
        where: { id: r.id, userId },
        data: {
          status: 'invited',
          addressEnc: null,
          addressHash: null,
          addressLast4: '',
          codeHash: null,
          codeExpiresAt: null,
        },
      });
      throw this.sendFailed(sent.reason);
    }
    return this.mine(userId, r.id);
  }

  /** Account: the member enters the code from their own session. */
  async verifyMine(
    userId: string,
    recipientId: string,
    code: string,
  ): Promise<AccountSummarySubscriptionDto> {
    const r = await this.prisma.notificationRecipient.findFirst({
      where: { id: recipientId, userId },
      select: { id: true, restaurantId: true },
    });
    if (!r) throw this.notFound();
    await this.verify(r.restaurantId, r.id, code, {
      userId,
      role: null,
      tier: 'FREE',
    });
    return this.mine(userId, r.id);
  }

  async resendMine(
    userId: string,
    recipientId: string,
  ): Promise<AccountSummarySubscriptionDto> {
    const r = await this.prisma.notificationRecipient.findFirst({
      where: { id: recipientId, userId },
      select: { id: true, restaurantId: true },
    });
    if (!r) throw this.notFound();
    const { tier } = await resolveEntitlement(this.prisma, r.restaurantId);
    await this.resend(r.restaurantId, r.id, { userId, role: null, tier });
    return this.mine(userId, r.id);
  }

  private async mine(
    userId: string,
    recipientId: string,
  ): Promise<AccountSummarySubscriptionDto> {
    const row = (await this.listMine(userId)).find(
      (m) => m.recipientId === recipientId,
    );
    if (!row) throw this.notFound();
    return row;
  }

  private notFound(): NotFoundException {
    return new NotFoundException({
      code: 'RECIPIENT_NOT_FOUND',
      message: 'That recipient no longer exists.',
    });
  }

  private stopped(): ConflictException {
    return new ConflictException({
      code: 'RECIPIENT_STOPPED',
      message:
        'This recipient stopped the summaries. Add the number again to send a new code.',
    });
  }
}
