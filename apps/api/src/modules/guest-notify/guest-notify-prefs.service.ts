import { Injectable, NotFoundException } from '@nestjs/common';
import {
  GUEST_NOTIFY_MATRIX,
  GUEST_NOTIFY_TYPES,
  compactGuestNotifyPrefs,
  resolveGuestNotifyPrefs,
  type GuestNotifyPrefs,
  type GuestNotifyType,
} from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { maskEmail } from 'src/lib/common/utils/pii-mask';
import { verifyGuestUnsubscribeToken } from 'src/lib/notify/guest-unsubscribe-token';
import { GuestPushService } from './guest-push.service';
import type {
  GuestNotifyPrefsDto,
  GuestNotifySettingsDto,
  GuestNotifyUnsubscribedDto,
} from './dto/guest-notify.dto';

/** Every switch spelled out (the page renders booleans, never "missing"). */
export function prefsDto(prefs: GuestNotifyPrefs): GuestNotifyPrefsDto {
  const out = {} as Record<GuestNotifyType, Record<string, boolean>>;
  for (const t of GUEST_NOTIFY_TYPES) {
    out[t] = Object.fromEntries(
      GUEST_NOTIFY_MATRIX[t].map((c) => [c, prefs[t]?.[c] !== false]),
    );
  }
  return out as unknown as GuestNotifyPrefsDto;
}

/**
 * The account's notification switches (`end_customers.notify_prefs`, CX10).
 * Every read and write is keyed by the signed-in account's own id.
 */
@Injectable()
export class GuestNotifyPrefsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly push: GuestPushService,
  ) {}

  /** The stored switches of an account (all on when it never chose). */
  async prefsOf(endCustomerId: string): Promise<GuestNotifyPrefs> {
    const row = await this.prisma.endCustomer.findUnique({
      where: { id: endCustomerId },
      select: { notifyPrefs: true },
    });
    return resolveGuestNotifyPrefs(row?.notifyPrefs);
  }

  async settings(endCustomerId: string): Promise<GuestNotifySettingsDto> {
    const ec = await this.prisma.endCustomer.findUnique({
      where: { id: endCustomerId },
      select: { email: true, emailVerified: true, notifyPrefs: true },
    });
    if (!ec) throw new NotFoundException('Account not found');
    const emailOk = !!ec.email && ec.emailVerified;
    return {
      prefs: prefsDto(resolveGuestNotifyPrefs(ec.notifyPrefs)),
      email: {
        available: emailOk,
        address: emailOk ? maskEmail(ec.email) : null,
      },
      push: { available: this.push.config().enabled },
      devices: await this.push.devices(endCustomerId),
    };
  }

  async update(
    endCustomerId: string,
    prefs: GuestNotifyPrefsDto,
  ): Promise<GuestNotifySettingsDto> {
    const next = compactGuestNotifyPrefs(resolveGuestNotifyPrefs(prefs));
    await this.prisma.endCustomer.update({
      where: { id: endCustomerId },
      data: { notifyPrefs: next as object },
      select: { id: true },
    });
    return this.settings(endCustomerId);
  }

  /**
   * `POST public/notifications/unsubscribe/:token` (RFC 8058 one-click, and
   * the email's link). Turns that type's email off; an unknown or tampered
   * token, or an erased account, answers the same 404.
   */
  async unsubscribe(token: string): Promise<GuestNotifyUnsubscribedDto> {
    const payload = verifyGuestUnsubscribeToken(token);
    if (!payload || payload.type !== 'reviewReplies') throw this.gone();
    const ec = await this.prisma.endCustomer.findUnique({
      where: { id: payload.endCustomerId },
      select: { notifyPrefs: true },
    });
    if (!ec) throw this.gone();
    const prefs = resolveGuestNotifyPrefs(ec.notifyPrefs) as Record<
      GuestNotifyType,
      Record<string, boolean>
    >;
    prefs[payload.type] = { ...prefs[payload.type], email: false };
    await this.prisma.endCustomer.update({
      where: { id: payload.endCustomerId },
      data: {
        notifyPrefs: compactGuestNotifyPrefs(
          prefs as GuestNotifyPrefs,
        ) as object,
      },
      select: { id: true },
    });
    return { type: 'reviewReplies' };
  }

  private gone(): NotFoundException {
    return new NotFoundException('This link no longer works.');
  }
}
