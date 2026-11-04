import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import {
  SUBPROCESSOR_CHANGES,
  SUBPROCESSOR_NOTICE_DAYS,
  type SubprocessorChange,
} from '@ocopus/domain';
import { writePlatformAudit } from 'src/lib/billing/platform-audit';
import { CronLock } from 'src/lib/locks';
import { MailService } from 'src/modules/mail/mail.service';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { normalizePreferences } from './auth.service';

const DAY_MS = 24 * 60 * 60 * 1000;
const ACTION = 'subprocessor.change_notice';

/**
 * `SUBPROCESSOR_NOTICES=off` holds the announcements without recording them,
 * so a preview or staging database with real owners on it sends nothing and
 * the notice still goes out once from the environment that leaves it on.
 */
export function noticesHeld(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.SUBPROCESSOR_NOTICES?.trim().toLowerCase() === 'off';
}

/** What one run did, per change (counts only). */
export interface SubprocessorNoticeResult {
  changeId: string;
  recipients: number;
  /** Fewer than 30 days before `effectiveFrom` when announced. */
  late: boolean;
}

/**
 * The owners' 30-day sub-processor change notice (compliance PR-5, DPA §6).
 *
 * Each entry in `SUBPROCESSOR_CHANGES` is announced once, by email, to every
 * owner of a live business whose `subprocessorNotices` preference is on (the
 * default). The announcement is recorded as a `subprocessor.change_notice`
 * platform audit row (counts only, no addresses), which is also what makes it
 * once-only. `MAIL_DELIVERY=off` suppresses the emails like any other send.
 */
@Injectable()
export class SubprocessorNoticeService {
  private readonly logger = new Logger(SubprocessorNoticeService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
  ) {}

  // 04:10 daily, off the other early-morning jobs.
  @Cron('10 4 * * *')
  @CronLock('auth:subprocessor-notice', { ttlMs: 15 * 60 * 1000 })
  async run(
    now: Date = new Date(),
    changes: readonly SubprocessorChange[] = SUBPROCESSOR_CHANGES,
  ): Promise<SubprocessorNoticeResult[]> {
    const results: SubprocessorNoticeResult[] = [];
    if (noticesHeld()) {
      this.logger.log('Sub-processor notices held (SUBPROCESSOR_NOTICES=off)');
      return results;
    }
    for (const change of changes) {
      const effective = new Date(`${change.effectiveFrom}T00:00:00+05:30`);
      if (Number.isNaN(effective.getTime()) || effective <= now) continue;
      const already = await this.prisma.platformAuditLog.findFirst({
        where: { action: ACTION, targetId: change.id },
        select: { id: true },
      });
      if (already) continue;
      results.push(await this.announce(change, effective, now));
    }
    return results;
  }

  /** Owners of live businesses who haven't turned the notice off. */
  async recipients(): Promise<{ id: string; email: string }[]> {
    const owners = await this.prisma.user.findMany({
      where: {
        deletionRequestedAt: null,
        ownedRestaurants: { some: { status: { not: 'deleted' } } },
      },
      select: { id: true, email: true, preferences: true },
    });
    return owners
      .filter((u) => normalizePreferences(u.preferences).subprocessorNotices)
      .map((u) => ({ id: u.id, email: u.email }));
  }

  private async announce(
    change: SubprocessorChange,
    effective: Date,
    now: Date,
  ): Promise<SubprocessorNoticeResult> {
    const late =
      effective.getTime() - now.getTime() < SUBPROCESSOR_NOTICE_DAYS * DAY_MS;
    const to = await this.recipients();
    const when = new Intl.DateTimeFormat('en-IN', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      timeZone: 'Asia/Kolkata',
    }).format(effective);
    const verb =
      change.kind === 'add'
        ? 'add'
        : change.kind === 'remove'
          ? 'stop using'
          : 'change how we use';
    for (const u of to) {
      await this.mail.sendBillingNotice(
        u.email,
        {
          subject: `Sub-processor change from ${when}`,
          preheader: `We plan to ${verb} ${change.subprocessor} from ${when}.`,
          heading: 'A change to our sub-processors',
          paragraphs: [
            `From ${when} we plan to ${verb} ${change.subprocessor}.`,
            change.summary,
            'Under our data processing terms you can object to this change before it takes effect by replying to this email. The full list is on our sub-processors page.',
            'You get this because you own a business on our service. You can turn these notices off in Account › Notifications.',
          ],
          actions: [],
        },
        `subprocessor-notice:${change.id}:${u.id}`,
      );
    }
    await writePlatformAudit(this.prisma, {
      actorUserId: null,
      action: ACTION,
      targetType: 'subprocessor',
      targetId: change.id,
      after: {
        recipients: to.length,
        late,
        effectiveFrom: change.effectiveFrom,
      },
    });
    if (late) {
      this.logger.warn(
        `Sub-processor change ${change.id} announced with less than ${SUBPROCESSOR_NOTICE_DAYS} days' notice`,
      );
    }
    this.logger.log(
      `Announced sub-processor change ${change.id} to ${to.length} owner(s)`,
    );
    return { changeId: change.id, recipients: to.length, late };
  }
}
