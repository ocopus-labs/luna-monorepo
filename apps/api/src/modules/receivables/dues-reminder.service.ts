import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  canManageDuesReminders,
  canSendDuesReminders,
  DUES_REMINDER_BULK_MAX,
  DUES_REMINDER_CHANNELS,
  DUES_REMINDER_COUNTED_STATUSES,
  DUES_REMINDER_MANUAL_COOLDOWN_MINUTES,
  type DuesReminderChannel,
  type DuesReminderSettings,
  type DuesReminderStatus,
  type DuesReminderTrigger,
} from '@ocopus/domain';
import {
  lockCustomerForCredit,
  statementLinkExpiry,
  type ReceivableSummary,
} from 'src/lib/receivables';
import { guestLocale } from 'src/lib/i18n/locale';
import { PrismaService } from 'src/modules/prisma';
import { duesReminderCopy } from './dues-reminder-copy';
import { DuesReminderSender, type DuesRecipient } from './dues-reminder-sender';
import {
  ReceivablesService,
  type ReceivableActor,
} from './receivables.service';
import { lastRemindedAt, loadReminderSettings } from './reminder-state';
import { StatementLinkService } from './statement-link.service';
import type {
  DuesReminderLogDto,
  DuesReminderMessageDto,
  DuesReminderPreviewDto,
  DuesReminderRecipientDto,
  DuesReminderResultDto,
  DuesReminderSendResponseDto,
  DuesReminderSettingsResponseDto,
  UpdateDuesReminderSettingsDto,
} from './dto/dues-reminder.dto';

const money = (v: { toFixed: (n: number) => string }) => v.toFixed(2);

/** One customer to remind, with the Receivables figures it quotes. */
export interface DuesTarget {
  customerId: string;
  summary: ReceivableSummary;
}

export interface DuesRun {
  businessId: string;
  currency: string;
  settings: DuesReminderSettings;
  trigger: DuesReminderTrigger;
  /** The member sending it; null for the schedule. */
  actor: ReceivableActor | null;
  /** Scheduled only: the ISO week key (one per customer a week). */
  weekKey: string | null;
  now: Date;
}

/** Why a customer gets nothing (no row is written for a reminder by hand). */
type Skip =
  | 'nothing_owed'
  | 'no_contact'
  | 'opted_out'
  | 'recent'
  | 'not_found'
  | 'already';

const P2002 = (err: unknown) =>
  err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';

/** No route but a contact on file: every chosen channel is unsubscribed. */
function noRouteReason(target: DuesRecipient): Skip {
  const hasContact = !!target.email || !!target.phone;
  return hasContact && target.optedOut.size > 0 ? 'opted_out' : 'no_contact';
}

function statusOf(o: {
  channels: DuesReminderChannel[];
  suppressed: boolean;
}): DuesReminderStatus {
  if (!o.channels.length) return 'failed';
  return o.suppressed && o.channels.length === 1 ? 'suppressed' : 'sent';
}

/** The first sendable customer, whose message the preview shows. */
interface Sample {
  target: DuesRecipient;
  summary: ReceivableSummary;
}

/** A customer's contact (null when nothing may go) and the routes it has. */
interface Reach {
  target: DuesRecipient | null;
  routes: Array<{ channel: DuesReminderChannel; to: string }>;
}

/** The link and the pending row a claim wrote. */
interface Claimed {
  reminderId: string;
  token: string;
  expiresAt: Date;
}

interface SentReminder {
  customerId: string;
  reminderId: string;
  status: DuesReminderStatus;
  channels: DuesReminderChannel[];
}

interface MessageQuery {
  businessId: string;
  settings: DuesReminderSettings;
  currency: string;
  sample: Sample | null;
  now: Date;
}

interface ManualCheck {
  summary: ReceivableSummary | undefined;
  target: DuesRecipient | null;
  routes: readonly unknown[];
  lastSent: Date | undefined;
  now: Date;
}

type Figures = { balance: string; overdue: string };

const figuresOf = (s: ReceivableSummary): Figures => ({
  balance: money(s.balance),
  overdue: money(s.overdue),
});

const figuresOrZero = (s: ReceivableSummary | undefined): Figures =>
  s ? figuresOf(s) : { balance: '0.00', overdue: '0.00' };

function manualSkip(c: ManualCheck): Skip | null {
  if (!c.target) return 'not_found';
  if (!c.summary || !c.summary.balance.gt(0)) return 'nothing_owed';
  if (!c.routes.length) return noRouteReason(c.target);
  return withinCooldown(c.lastSent, c.now) ? 'recent' : null;
}

function withinCooldown(lastSent: Date | undefined, now: Date): boolean {
  const cooldown = DUES_REMINDER_MANUAL_COOLDOWN_MINUTES * 60_000;
  return !!lastSent && now.getTime() - lastSent.getTime() < cooldown;
}

/** The schedule has already checked its own rules; it only needs someone to reach. */
function scheduledSkip(r: Reach): Skip | null {
  if (!r.target) return 'not_found';
  return r.routes.length ? null : noRouteReason(r.target);
}

function skipOf(
  run: DuesRun,
  t: DuesTarget,
  r: Reach & { lastSent: Date | undefined },
): Skip | null {
  if (run.trigger !== 'manual') return scheduledSkip(r);
  return manualSkip({ ...r, summary: t.summary, now: run.now });
}

function recordsUnreachable(
  run: DuesRun,
  target: DuesRecipient | null,
  skip: Skip,
): boolean {
  return run.trigger === 'scheduled' && !!target && skip !== 'not_found';
}

function sampleOf(
  skip: Skip | null,
  target: DuesRecipient | null,
  summary: ReceivableSummary | undefined,
): Sample | null {
  if (skip) return null;
  return target && summary ? { target, summary } : null;
}

function skipped(customerId: string, skip: Skip): DuesReminderResultDto {
  return { customerId, status: 'skipped', channels: [], skip };
}

/** Throws ROLE_REQUIRED unless the member's role may do this (a null role is the owner path). */
function assertRole(
  actor: ReceivableActor,
  allowed: (role: string) => boolean,
  o: { message: string },
): void {
  if (actor.role == null || allowed(actor.role)) return;
  throw new ForbiddenException({
    code: 'ROLE_REQUIRED',
    message: o.message,
    details: { required: 'manager' },
  });
}

type SettingsData = ReturnType<typeof settingsData>;

function settingsData(
  dto: UpdateDuesReminderSettingsDto,
  actor: ReceivableActor,
) {
  return {
    enabled: dto.enabled,
    overdueDays: dto.overdueDays,
    quietStart: dto.quietStart,
    quietEnd: dto.quietEnd,
    channels: DUES_REMINDER_CHANNELS.filter((c) => dto.channels.includes(c)),
    linkDays: dto.linkDays,
    updatedBy: actor.userId,
  };
}

/** Create or bump the row, refusing a stale `expectedVersion` (optimistic lock). */
async function writeSettings(
  tx: Prisma.TransactionClient,
  businessId: string,
  expectedVersion: number | undefined,
  data: SettingsData,
): Promise<void> {
  const cur = await tx.receivableReminderSettings.findUnique({
    where: { businessId },
    select: { version: true },
  });
  const current = cur?.version ?? 0;
  if (expectedVersion !== undefined && expectedVersion !== current)
    throw settingsConflict(current);
  if (!cur) {
    await tx.receivableReminderSettings.create({
      data: { businessId, ...data, version: 1 },
    });
    return;
  }
  const r = await tx.receivableReminderSettings.updateMany({
    where: { businessId, version: current },
    data: { ...data, version: current + 1 },
  });
  if (r.count !== 1) throw settingsConflict(current);
}

function settingsAudit(
  businessId: string,
  actor: ReceivableActor,
  data: SettingsData,
) {
  return {
    businessId,
    userId: actor.userId,
    action: 'receivables.reminder_settings',
    resource: 'business',
    resourceId: businessId,
    details: {
      enabled: data.enabled,
      overdueDays: data.overdueDays,
      quietStart: data.quietStart,
      quietEnd: data.quietEnd,
      channels: data.channels,
      linkDays: data.linkDays,
    },
    ipAddress: actor.context?.ipAddress,
    userAgent: actor.context?.userAgent,
  };
}

function selectionInvalid() {
  return new BadRequestException({
    code: 'DUES_REMINDER_SELECTION_INVALID',
    message: `Pick between 1 and ${DUES_REMINDER_BULK_MAX} customers to remind.`,
    details: { max: DUES_REMINDER_BULK_MAX },
  });
}

/**
 * RX-69: dues reminders (retail-erp-plan §9 K1). A reminder sends the
 * customer a fresh statement link ({@link StatementLinkService}) by the
 * business's chosen channels ({@link DuesReminderSender}), quoting the
 * balance and overdue from `ReceivablesService.summariesOf` (the
 * Receivables page's own figures), and logs it (`receivable_reminders`:
 * ids, channels and amounts only). By hand from Receivables (MANAGER+ and
 * ACCOUNTANT) or by the schedule (`DuesReminderScheduler`, off by default).
 *
 * The link and the pending reminder are written in one transaction; the
 * sends happen after it commits (never a network call inside a
 * transaction), then the row records how it went. A scheduled reminder is
 * keyed by (customer, ISO week): a second instance's insert fails on the
 * partial unique index and sends nothing.
 */
@Injectable()
export class DuesReminderService {
  private readonly logger = new Logger(DuesReminderService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly receivables: ReceivablesService,
    private readonly links: StatementLinkService,
    private readonly sender: DuesReminderSender,
  ) {}

  // ── Settings ─────────────────────────────────────────────────────────

  async getSettings(
    businessId: string,
  ): Promise<DuesReminderSettingsResponseDto> {
    const { version, ...settings } = await loadReminderSettings({
      db: this.prisma,
      businessId,
    });
    return {
      settings,
      version,
      channels: DUES_REMINDER_CHANNELS.map((channel) => ({
        channel,
        available: this.sender.channelAvailable(channel),
      })),
    };
  }

  async updateSettings(
    businessId: string,
    dto: UpdateDuesReminderSettingsDto,
    actor: ReceivableActor,
  ): Promise<DuesReminderSettingsResponseDto> {
    assertRole(actor, canManageDuesReminders, {
      message: 'Only a manager can change the reminder schedule.',
    });
    const data = settingsData(dto, actor);
    await this.prisma.$transaction(async (tx) => {
      await writeSettings(tx, businessId, dto.expectedVersion, data);
      await tx.auditLog.create({
        data: settingsAudit(businessId, actor, data),
      });
    });
    return this.getSettings(businessId);
  }

  // ── Preview and send by hand ─────────────────────────────────────────

  async preview(
    businessId: string,
    customerIds: readonly string[],
  ): Promise<DuesReminderPreviewDto> {
    const ids = checkSelection(customerIds);
    const settings = await loadReminderSettings({
      db: this.prisma,
      businessId,
    });
    const { summaries, currency } = await this.receivables.summariesOf(
      businessId,
      ids,
    );
    const [names, last] = await Promise.all([
      this.namesOf(businessId, ids),
      lastRemindedAt({ db: this.prisma, businessId }, ids),
    ]);
    const now = new Date();
    const recipients: DuesReminderRecipientDto[] = [];
    let sample: Sample | null = null;
    for (const id of ids) {
      const summary = summaries.get(id);
      const lastSent = last.get(id);
      const { target, routes } = await this.reach(
        businessId,
        id,
        settings.channels,
      );
      const skip = manualSkip({ summary, target, routes, lastSent, now });
      sample ??= sampleOf(skip, target, summary);
      recipients.push({
        customerId: id,
        name: names.get(id) ?? '',
        currency,
        ...figuresOrZero(summary),
        lastRemindedAt: lastSent?.toISOString() ?? null,
        routes: skip ? [] : routes,
        skip,
      });
    }
    return {
      message: await this.messageOf({
        businessId,
        settings,
        currency,
        sample,
        now,
      }),
      recipients,
      sendable: recipients.filter((r) => !r.skip).length,
    };
  }

  async sendManual(
    businessId: string,
    customerIds: readonly string[],
    actor: ReceivableActor,
  ): Promise<DuesReminderSendResponseDto> {
    assertRole(actor, canSendDuesReminders, {
      message: 'Only a manager or the accountant can send reminders.',
    });
    const ids = checkSelection(customerIds);
    const settings = await loadReminderSettings({
      db: this.prisma,
      businessId,
    });
    const { summaries, currency } = await this.receivables.summariesOf(
      businessId,
      ids,
    );
    const run: DuesRun = {
      businessId,
      currency,
      settings,
      trigger: 'manual',
      actor,
      weekKey: null,
      now: new Date(),
    };
    const last = await lastRemindedAt({ db: this.prisma, businessId }, ids);
    const results: DuesReminderResultDto[] = [];
    for (const id of ids) {
      results.push(
        await this.remindOne(
          run,
          { customerId: id, summary: summaries.get(id) },
          last.get(id),
        ),
      );
    }
    return tally(results);
  }

  /**
   * Remind one customer. Exposed for the scheduler, which has already
   * checked the schedule's rules (overdue days, the weekly gap).
   */
  async remindOne(
    run: DuesRun,
    t: DuesTarget,
    lastSent?: Date,
  ): Promise<DuesReminderResultDto> {
    const { target, routes } = await this.reach(
      run.businessId,
      t.customerId,
      run.settings.channels,
    );
    const skip = skipOf(run, t, { target, routes, lastSent });
    if (skip) {
      // The schedule records a customer it can't reach, once a week, so it
      // doesn't look at them again every tick; by hand nothing is written.
      if (recordsUnreachable(run, target, skip))
        await this.recordUnreachable(run, t, skip);
      return skipped(t.customerId, skip);
    }
    const claimed = await this.claim(run, t);
    if (!claimed)
      return skipped(
        t.customerId,
        run.trigger === 'manual' ? 'recent' : 'already',
      );
    return this.deliver(run, t, target, claimed);
  }

  // ── The log on the customer ──────────────────────────────────────────

  async log(
    businessId: string,
    customerId: string,
  ): Promise<DuesReminderLogDto> {
    const rows = await this.prisma.receivableReminder.findMany({
      where: { businessId, customerId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 50,
    });
    const userIds = [
      ...new Set(rows.map((r) => r.sentBy).filter((v): v is string => !!v)),
    ];
    const linkIds = rows.map((r) => r.linkId).filter((v): v is string => !!v);
    const [users, links] = await Promise.all([
      userIds.length
        ? this.prisma.user.findMany({
            where: { id: { in: userIds } },
            select: { id: true, name: true },
          })
        : Promise.resolve([] as Array<{ id: string; name: string }>),
      linkIds.length
        ? this.prisma.customerStatementLink.findMany({
            where: { businessId, id: { in: linkIds } },
            select: { id: true, lastOpenedAt: true },
          })
        : Promise.resolve(
            [] as Array<{ id: string; lastOpenedAt: Date | null }>,
          ),
    ]);
    const nameOf = new Map(users.map((u) => [u.id, u.name]));
    const openedOf = new Map(links.map((l) => [l.id, l.lastOpenedAt]));
    return {
      reminders: rows.map((r) => ({
        id: r.id,
        createdAt: r.createdAt.toISOString(),
        trigger: r.trigger as DuesReminderTrigger,
        sentByName: r.sentBy ? (nameOf.get(r.sentBy) ?? null) : null,
        status: r.status as DuesReminderStatus,
        channels: r.channels as DuesReminderChannel[],
        currency: r.currency,
        balance: money(r.balance),
        overdue: money(r.overdue),
        openedAt: (r.linkId && openedOf.get(r.linkId)?.toISOString()) || null,
      })),
    };
  }

  // ── Internals ────────────────────────────────────────────────────────

  /** The customer's contact and where a reminder would go on these channels. */
  private async reach(
    businessId: string,
    customerId: string,
    channels: readonly DuesReminderChannel[],
  ): Promise<Reach> {
    const target = await this.sender.recipient(businessId, customerId);
    const routes = target ? this.sender.routes(target, channels) : [];
    return { target, routes };
  }

  /** Send a claimed reminder (after the claim's transaction), then log how it went. */
  private async deliver(
    run: DuesRun,
    t: DuesTarget,
    target: DuesRecipient,
    claimed: Claimed,
  ): Promise<DuesReminderResultDto> {
    const outcome = await this.sender.send(
      run.businessId,
      target,
      run.settings.channels,
      {
        reminderId: claimed.reminderId,
        token: claimed.token,
        ...figuresOf(t.summary),
        currency: run.currency,
        expiresAt: claimed.expiresAt,
      },
    );
    const status = statusOf(outcome);
    await this.prisma.receivableReminder.updateMany({
      where: { id: claimed.reminderId, businessId: run.businessId },
      data: {
        status,
        channels: outcome.channels,
        sentAt: outcome.channels.length ? new Date() : null,
      },
    });
    if (run.actor)
      await this.audit(run, {
        customerId: t.customerId,
        reminderId: claimed.reminderId,
        status,
        channels: outcome.channels,
      });
    return {
      customerId: t.customerId,
      status,
      channels: outcome.channels,
      skip: null,
    };
  }

  /** The link and the pending row, in one transaction; null when this week's scheduled one exists. */
  private async claim(run: DuesRun, t: DuesTarget): Promise<Claimed | null> {
    try {
      return await this.prisma.$transaction((tx) => this.claimInTx(tx, run, t));
    } catch (err) {
      if (run.trigger === 'scheduled' && P2002(err)) return null;
      throw err;
    }
  }

  private async claimInTx(
    tx: Prisma.TransactionClient,
    run: DuesRun,
    t: DuesTarget,
  ): Promise<Claimed | null> {
    // Two sends for one customer (a double click, two tabs) serialise
    // on the customer's row; the second sees the first's reminder.
    if (!(await lockCustomerForCredit(tx, run.businessId, t.customerId)))
      return null;
    if (
      run.trigger === 'manual' &&
      (await this.recentManual(tx, run, t.customerId))
    )
      return null;
    const link = await this.links.issue(tx, {
      businessId: run.businessId,
      customerId: t.customerId,
      days: run.settings.linkDays,
      createdBy: run.actor?.userId ?? null,
      now: run.now,
    });
    const row = await tx.receivableReminder.create({
      data: {
        businessId: run.businessId,
        customerId: t.customerId,
        linkId: link.id,
        trigger: run.trigger,
        sentBy: run.actor?.userId ?? null,
        status: 'pending',
        ...figuresOf(t.summary),
        currency: run.currency,
        weekKey: run.weekKey,
      },
      select: { id: true },
    });
    return {
      reminderId: row.id,
      token: link.token,
      expiresAt: link.expiresAt,
    };
  }

  /** A counted reminder to this customer inside the manual cooldown. */
  private async recentManual(
    tx: Prisma.TransactionClient,
    run: DuesRun,
    customerId: string,
  ): Promise<boolean> {
    const since = new Date(
      run.now.getTime() - DUES_REMINDER_MANUAL_COOLDOWN_MINUTES * 60_000,
    );
    const n = await tx.receivableReminder.count({
      where: {
        businessId: run.businessId,
        customerId,
        status: { in: [...DUES_REMINDER_COUNTED_STATUSES] },
        createdAt: { gte: since },
      },
    });
    return n > 0;
  }

  private async recordUnreachable(
    run: DuesRun,
    t: DuesTarget,
    skip: Skip,
  ): Promise<void> {
    try {
      await this.prisma.receivableReminder.create({
        data: {
          businessId: run.businessId,
          customerId: t.customerId,
          trigger: 'scheduled',
          status: skip === 'opted_out' ? 'opted_out' : 'no_contact',
          ...figuresOf(t.summary),
          currency: run.currency,
          weekKey: run.weekKey,
        },
      });
    } catch (err) {
      if (!P2002(err)) throw err;
    }
  }

  private async audit(run: DuesRun, sent: SentReminder): Promise<void> {
    const { customerId, reminderId, status, channels } = sent;
    try {
      await this.prisma.auditLog.create({
        data: {
          businessId: run.businessId,
          userId: run.actor?.userId,
          action: 'receivables.reminder_sent',
          resource: 'customer',
          resourceId: customerId,
          details: { reminderId, status, channels },
          ipAddress: run.actor?.context?.ipAddress,
          userAgent: run.actor?.context?.userAgent,
        },
      });
    } catch (err) {
      this.logger.warn(`Dues reminder audit not saved: ${(err as Error).name}`);
    }
  }

  private async namesOf(
    businessId: string,
    ids: readonly string[],
  ): Promise<Map<string, string>> {
    const rows = await this.prisma.customer.findMany({
      where: { businessId, id: { in: [...ids] } },
      select: { id: true, name: true },
    });
    return new Map(rows.map((r) => [r.id, r.name]));
  }

  /** The message as the first sendable customer would read it (the link a placeholder). */
  private async messageOf(q: MessageQuery): Promise<DuesReminderMessageDto> {
    const { businessId, settings, currency, sample, now } = q;
    const target =
      sample?.target ?? (await this.placeholderRecipient(businessId));
    const figures = {
      ...figuresOrZero(sample?.summary),
      currency,
      expiresAt: statementLinkExpiry(now, settings.linkDays),
    };
    const p = this.sender.params(target, figures, '[statement link]');
    const t = duesReminderCopy(target.locale);
    const email = t.email(p);
    const phoneOn = (['sms', 'whatsapp'] as const).some(
      (c) =>
        settings.channels.includes(c) &&
        this.sender.channelAvailable(c, target.locale),
    );
    return {
      locale: target.locale,
      subject: email.subject,
      heading: email.heading,
      paragraphs: email.paragraphs,
      actionLabel: email.actions[0]?.label ?? '',
      footer: t.because(target.businessName),
      sms: phoneOn ? t.sms(p) : null,
    };
  }

  private async placeholderRecipient(
    businessId: string,
  ): Promise<DuesRecipient> {
    const b = await this.prisma.business.findUnique({
      where: { id: businessId },
      select: { name: true, timezone: true, settings: true },
    });
    return {
      businessName: b?.name ?? '',
      timeZone: b?.timezone || 'Asia/Kolkata',
      locale: guestLocale(null, b?.settings),
      phone: null,
      phoneLast4: null,
      email: null,
      optedOut: new Set(),
    };
  }
}

function checkSelection(ids: readonly string[]): string[] {
  const unique = [...new Set(ids)];
  if (!unique.length || unique.length > DUES_REMINDER_BULK_MAX)
    throw selectionInvalid();
  return unique;
}

function settingsConflict(currentVersion: number) {
  return new ConflictException({
    code: 'SETTINGS_CONFLICT',
    message:
      'Someone else saved these settings since you opened them. Reload to see their changes, then try again.',
    details: { section: 'dues-reminders', currentVersion },
  });
}

function tally(results: DuesReminderResultDto[]): DuesReminderSendResponseDto {
  const count = (f: (r: DuesReminderResultDto) => boolean) =>
    results.filter(f).length;
  return {
    sent: count((r) => r.status === 'sent' || r.status === 'suppressed'),
    skipped: count((r) => r.status === 'skipped'),
    failed: count((r) => r.status === 'failed'),
    results,
  };
}
