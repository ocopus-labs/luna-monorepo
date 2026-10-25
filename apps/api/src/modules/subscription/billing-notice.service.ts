import { Injectable, Logger, Optional } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { CronLock } from 'src/lib/locks';
import { PrismaService } from 'src/modules/prisma';
import {
  MailService,
  type BillingNoticeData,
  type EmailAttachment,
} from 'src/modules/mail';
import { PlatformInvoiceService, documentFilename } from '../platform-invoice';
import { formatPaiseInr } from 'src/lib/billing';
import {
  billingConfig,
  DAY_MS,
  isGatewayBilled,
  LIVE_STATUSES,
  PLATFORM_TIME_ZONE,
} from 'src/lib/billing';
import { primaryFrontendUrl } from 'src/lib/common/utils';
import { startOfDayInTz } from 'src/lib/common/utils/date.util';

export type NoticeResult =
  'sent' | 'suppressed' | 'duplicate' | 'deferred' | 'failed';

const dateFmt = new Intl.DateTimeFormat('en-IN', {
  timeZone: PLATFORM_TIME_ZONE,
  day: 'numeric',
  month: 'short',
  year: 'numeric',
});
const fmtDate = (d: Date) => dateFmt.format(d);

/** A delivery row left `failed` by a crashed run is retried after this. */
const STALE_CLAIM_MS = 10 * 60 * 1000;

/**
 * `BillingNoticeJob` (platform-admin brief §11). Every billing email —
 * migration, comp ending (T-14, T-3, T0), trial ending (T-3), payment
 * failed, on hold — goes through here and `MailService`:
 *
 * - templates only; recipient = the subscription's billing user;
 * - once per (notice key, user): the `notice_deliveries` row is claimed
 *   before sending (INSERT … ON CONFLICT DO NOTHING), so a retry or a second
 *   worker never sends twice;
 * - `MAIL_DELIVERY=off` → `suppressed`, still recorded, so turning mail on
 *   doesn't resend history;
 * - throttled to `BILLING_NOTICE_PER_MINUTE` (60) and a platform cap of
 *   `BILLING_NOTICE_DAILY_CAP` (2,000) per IST day; over the cap the notice
 *   is `deferred` and the next hourly run picks it up.
 */
@Injectable()
export class BillingNoticeService {
  private readonly logger = new Logger(BillingNoticeService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
    @Optional() private readonly invoices?: PlatformInvoiceService,
  ) {}

  private billingUrl(biz: { type: string; slug: string }) {
    return `${primaryFrontendUrl()}/${biz.type}/${biz.slug}/settings/billing`;
  }

  /**
   * §3.6: after a business moves to a new owner (admin transfer, or RX-36 the
   * self-serve franchise outlet transfer), the new owner is asked to choose
   * a plan before a paid plan the previous owner pays for ends. Sent once
   * per (business, new owner); nothing when the new owner already pays or
   * no gateway plan is set to end.
   */
  async notifyNewOwner(businessId: string, newOwnerId: string): Promise<void> {
    const [business, live] = await Promise.all([
      this.prisma.business.findUnique({
        where: { id: businessId },
        select: { name: true, slug: true, type: true },
      }),
      this.prisma.subscription.findFirst({
        where: { businessId, status: { in: [...LIVE_STATUSES] } },
        select: {
          source: true,
          cancelAtPeriodEnd: true,
          currentPeriodEnd: true,
          billingUserId: true,
          plan: { select: { displayName: true } },
        },
      }),
    ]);
    if (!business || !live || live.billingUserId === newOwnerId) return;
    if (!isGatewayBilled(live) || !live.cancelAtPeriodEnd) return;
    const owner = await this.prisma.user.findUnique({
      where: { id: newOwnerId },
      select: { email: true },
    });
    if (!owner) return;
    const ends = live.currentPeriodEnd
      ? fmtDate(live.currentPeriodEnd)
      : 'the end of the billing period';
    const url = this.billingUrl(business);
    await this.deliver(
      `ownership_transfer:${businessId}:${newOwnerId}`,
      newOwnerId,
      businessId,
      () =>
        Promise.resolve({
          email: owner.email,
          data: {
            subject: `You now own ${business.name}: choose its plan`,
            preheader: `The current plan ends on ${ends}`,
            heading: `You now own ${business.name}`,
            paragraphs: [
              `${business.name} was moved to your account. Its ${live.plan.displayName} plan is paid by the previous owner and ends on ${ends}.`,
              'Choose a plan before then to keep its features; otherwise it moves to Free.',
            ],
            actions: [{ label: 'Choose a plan', url }],
          },
        }),
    );
  }

  /**
   * Claim, cap, send, record. `deferred` leaves a retryable row.
   */
  async deliver(
    noticeKey: string,
    userId: string,
    businessId: string | null,
    build: () => Promise<{
      email: string;
      data: BillingNoticeData;
      attachments?: EmailAttachment[];
    } | null>,
    now = new Date(),
  ): Promise<NoticeResult> {
    const claimed = await this.prisma.noticeDelivery.createMany({
      data: [
        { noticeKey, userId, businessId, status: 'failed', error: 'claimed' },
      ],
      skipDuplicates: true,
    });
    if (claimed.count === 0) {
      // Retry only a deferred, or a claim a crashed run never finished.
      const retry = await this.prisma.noticeDelivery.updateMany({
        where: {
          noticeKey,
          userId,
          status: 'failed',
          OR: [
            { error: { startsWith: 'deferred' } },
            { updatedAt: { lt: new Date(now.getTime() - STALE_CLAIM_MS) } },
          ],
        },
        data: { error: 'claimed' },
      });
      if (retry.count === 0) return 'duplicate';
    }

    const setStatus = (
      status: 'sent' | 'suppressed' | 'failed',
      error: string | null,
    ) =>
      this.prisma.noticeDelivery.updateMany({
        where: { noticeKey, userId },
        data: { status, error },
      });

    const cfg = billingConfig();
    const dayStart = startOfDayInTz(now, PLATFORM_TIME_ZONE);
    const [today, lastMinute] = await Promise.all([
      this.prisma.noticeDelivery.count({
        where: {
          status: 'sent',
          updatedAt: { gte: dayStart },
          // TAX-3 e-invoice alerts share the table, not the billing caps.
          NOT: { noticeKey: { startsWith: 'einvoice:' } },
        },
      }),
      this.prisma.noticeDelivery.count({
        where: {
          status: 'sent',
          updatedAt: { gte: new Date(now.getTime() - 60_000) },
          NOT: { noticeKey: { startsWith: 'einvoice:' } },
        },
      }),
    ]);
    if (today >= cfg.noticeDailyCap || lastMinute >= cfg.noticePerMinute) {
      await setStatus(
        'failed',
        today >= cfg.noticeDailyCap
          ? 'deferred: daily cap'
          : 'deferred: per-minute cap',
      );
      return 'deferred';
    }

    let built: Awaited<ReturnType<typeof build>>;
    try {
      built = await build();
    } catch (err) {
      // E.g. the invoice PDF failed to render: leave it retryable, never stuck.
      const message = err instanceof Error ? err.name : 'Error';
      await setStatus('failed', `deferred: build failed (${message})`);
      this.logger.warn(`Billing notice ${noticeKey} not built: ${message}`);
      return 'failed';
    }
    if (!built) {
      await setStatus('suppressed', 'nothing to send');
      return 'suppressed';
    }
    try {
      const res = await this.mail.sendBillingNotice(
        built.email,
        built.data,
        `notice:${noticeKey}:${userId}`,
        built.attachments,
      );
      await setStatus(res.suppressed ? 'suppressed' : 'sent', null);
      return res.suppressed ? 'suppressed' : 'sent';
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await setStatus('failed', `deferred: ${message}`.slice(0, 500));
      this.logger.warn(`Billing notice ${noticeKey} failed: ${message}`);
      return 'failed';
    }
  }

  private async payer(userId: string) {
    return this.prisma.user.findUnique({
      where: { id: userId },
      select: { email: true, name: true },
    });
  }

  /**
   * Our GST invoice or credit note, with the PDF attached and a link to the
   * billing page (Razorpay brief §8.7). Once per document (`invoice:<id>`);
   * `MAIL_DELIVERY=off` suppresses it like every other notice. Amounts are
   * incl. GST; the body carries no GSTIN.
   */
  async notifyInvoice(documentId: string): Promise<NoticeResult> {
    const invoices = this.invoices;
    if (!invoices) return 'suppressed';
    const found = await invoices.forEmail(documentId);
    if (!found?.billingUserId) return 'suppressed';
    const { doc, billingUserId } = found;
    const biz = doc.business;
    const isCredit = doc.kind === 'credit_note';
    const result = await this.deliver(
      `invoice:${doc.id}`,
      billingUserId,
      doc.businessId,
      async () => {
        const user = await this.payer(billingUserId);
        if (!user) return null;
        const pdf = await invoices.renderPdf(doc);
        const amount = `₹${formatPaiseInr(doc.totalPaise)}`;
        const data: BillingNoticeData = isCredit
          ? {
              subject: `${biz.name}: credit note ${doc.number}`,
              preheader: `A credit of ${amount} for ${biz.name}.`,
              heading: `Credit note ${doc.number}`,
              paragraphs: [
                `We issued a credit note of ${amount} (incl. GST) to ${biz.name} for a refund.`,
                'The PDF is attached. It is also on the billing page with your invoices.',
              ],
              actions: [{ label: 'Open billing', url: this.billingUrl(biz) }],
            }
          : {
              subject: `${biz.name}: tax invoice ${doc.number}`,
              preheader: `${amount} paid for ${biz.name}.`,
              heading: `Tax invoice ${doc.number}`,
              paragraphs: [
                `Thanks for your payment of ${amount} (incl. GST) for ${biz.name}.`,
                doc.description,
                'The GST tax invoice is attached. It is also on the billing page with your earlier invoices.',
              ],
              actions: [{ label: 'Open billing', url: this.billingUrl(biz) }],
            };
        return {
          email: user.email,
          data,
          attachments: [
            {
              filename: documentFilename(doc.number),
              content: pdf,
              contentType: 'application/pdf',
            },
          ],
        };
      },
    );
    // Only a real send: a suppressed notice is recorded but never stamped.
    if (result === 'sent') {
      await invoices.markEmailed(doc.id, doc.businessId);
    }
    return result;
  }

  /** Payment failed (past due) and on hold, after the webhook commits. */
  async notifySubscription(
    kind: 'payment_failed' | 'on_hold',
    subscriptionId: string,
  ): Promise<NoticeResult> {
    const sub = await this.prisma.subscription.findUnique({
      where: { id: subscriptionId },
      include: {
        plan: { select: { displayName: true } },
        business: { select: { name: true, type: true, slug: true } },
      },
    });
    if (!sub?.business) return 'suppressed';
    const biz = sub.business;
    const period = sub.currentPeriodEnd?.toISOString().slice(0, 10) ?? 'none';
    return this.deliver(
      `${kind}:${sub.id}:${period}`,
      sub.billingUserId,
      sub.businessId,
      async () => {
        const user = await this.payer(sub.billingUserId);
        if (!user) return null;
        const url = this.billingUrl(biz);
        const data: BillingNoticeData =
          kind === 'payment_failed'
            ? {
                subject: `${biz.name}: payment failed`,
                preheader: `We couldn't charge the ${sub.plan.displayName} plan for ${biz.name}.`,
                heading: 'Payment failed',
                paragraphs: [
                  `We couldn't collect the renewal for ${biz.name} on the ${sub.plan.displayName} plan.`,
                  sub.pastDueEndsAt
                    ? `Everything keeps working until ${fmtDate(sub.pastDueEndsAt)}. Update the payment method before then to keep the plan.`
                    : 'Update the payment method to keep the plan.',
                ],
                actions: [{ label: 'Update payment method', url }],
              }
            : {
                subject: `${biz.name}: plan on hold`,
                preheader: `${biz.name} is on the Free plan until a payment goes through.`,
                heading: 'Your plan is on hold',
                paragraphs: [
                  `We still couldn't collect the payment for ${biz.name}, so its ${sub.plan.displayName} plan is on hold and the business is on the Free plan.`,
                  'Paid features stay read-only for 7 days. Choose a plan to restore them.',
                ],
                actions: [{ label: 'Choose a plan', url }],
              };
        return { email: user.email, data };
      },
    );
  }

  /**
   * The per-payer migration notice (§3.2): which business keeps the plan,
   * which stay on it free and until when.
   */
  async notifyMigration(userId: string): Promise<NoticeResult> {
    return this.deliver(`migration:20261023`, userId, null, async () => {
      const [user, rows] = await Promise.all([
        this.payer(userId),
        this.prisma.subscription.findMany({
          where: {
            billingUserId: userId,
            status: 'active',
            source: { in: ['dodo', 'comp'] }, // dodo-only: the 2026-10-23 account-era migration notice
          },
          include: {
            plan: { select: { displayName: true } },
            business: { select: { name: true, type: true, slug: true } },
          },
          orderBy: { createdAt: 'asc' },
        }),
      ]);
      const primary = rows.find((r) => r.source === 'dodo'); // dodo-only (migration notice)
      const comps = rows.filter((r) => r.source === 'comp');
      if (!user || !primary?.business) return null;
      const until = comps[0]?.compUntil;
      return {
        email: user.email,
        data: {
          subject: `Your ${primary.plan.displayName} plan now belongs to ${primary.business.name}`,
          preheader: 'Plans are now per business.',
          heading: 'Plans are now per business',
          paragraphs: [
            `Your ${primary.plan.displayName} plan now belongs to ${primary.business.name}. Nothing about its charge changes.`,
            comps.length > 0 && until
              ? `${comps.length} other ${comps.length === 1 ? 'business stays' : 'businesses stay'} on ${primary.plan.displayName} free until ${fmtDate(until)}. After that each one is billed on its own, or moves to the Free plan.`
              : 'You have no other businesses on this plan.',
          ],
          actions: [
            {
              label: 'See your businesses and plans',
              url: `${primaryFrontendUrl()}/dashboard/billing`,
            },
          ],
        },
      };
    });
  }

  /** Comp ending: T-14, T-3 and T0, one email per payer and stage. */
  private async compNotices(now: Date): Promise<number> {
    const stages: Array<{ key: string; from: Date; to: Date; status: string }> =
      [
        {
          key: 'comp_t14',
          from: new Date(now.getTime() + 3 * DAY_MS),
          to: new Date(now.getTime() + 14 * DAY_MS),
          status: 'active',
        },
        {
          key: 'comp_t3',
          from: now,
          to: new Date(now.getTime() + 3 * DAY_MS),
          status: 'active',
        },
        // T0: the comp has lapsed to Free (hourly job); offer the checkout.
        {
          key: 'comp_t0',
          from: new Date(now.getTime() - 2 * DAY_MS),
          to: now,
          status: 'expired',
        },
      ];
    let n = 0;
    for (const stage of stages) {
      const rows = await this.prisma.subscription.findMany({
        where: {
          status: stage.status,
          source: 'comp',
          compUntil: { gt: stage.from, lte: stage.to },
        },
        include: {
          plan: { select: { displayName: true } },
          business: { select: { name: true, type: true, slug: true } },
        },
        take: 500,
      });
      const byPayer = new Map<string, typeof rows>();
      for (const r of rows) {
        byPayer.set(r.billingUserId, [
          ...(byPayer.get(r.billingUserId) ?? []),
          r,
        ]);
      }
      for (const [userId, list] of byPayer) {
        const until = list[0].compUntil!;
        const result = await this.deliver(
          `${stage.key}:${until.toISOString().slice(0, 10)}`,
          userId,
          null,
          async () => {
            const user = await this.payer(userId);
            if (!user) return null;
            return {
              email: user.email,
              data: {
                subject: `${list.length === 1 ? list[0].business!.name : `${list.length} businesses`}: free plan ends ${fmtDate(until)}`,
                preheader: `Choose a plan for each business before ${fmtDate(until)}.`,
                heading:
                  stage.key === 'comp_t0'
                    ? `Your free ${list[0].plan.displayName} has ended`
                    : `Your free ${list[0].plan.displayName} ends ${fmtDate(until)}`,
                paragraphs: [
                  `These businesses stay on ${list[0].plan.displayName} free until ${fmtDate(until)}. After that each moves to the Free plan unless you choose a plan for it.`,
                ],
                actions: list.map((r) => ({
                  label: `Keep ${r.plan.displayName} for ${r.business!.name}`,
                  url: this.billingUrl(r.business!),
                })),
              },
            };
          },
          now,
        );
        if (result === 'sent' || result === 'suppressed') n++;
      }
    }
    return n;
  }

  /** Trial ending (T-3), once per trial row. */
  private async trialNotices(now: Date): Promise<number> {
    const rows = await this.prisma.subscription.findMany({
      where: {
        status: 'trialing',
        trialEnd: { gt: now, lte: new Date(now.getTime() + 3 * DAY_MS) },
      },
      include: {
        plan: { select: { displayName: true } },
        business: { select: { name: true, type: true, slug: true } },
      },
      take: 500,
    });
    let n = 0;
    for (const r of rows) {
      const result = await this.deliver(
        `trial_ending:${r.id}`,
        r.billingUserId,
        r.businessId,
        async () => {
          const user = await this.payer(r.billingUserId);
          if (!user || !r.business) return null;
          return {
            email: user.email,
            data: {
              subject: `${r.business.name}: your free trial ends ${fmtDate(r.trialEnd!)}`,
              preheader: `Choose a plan to keep ${r.plan.displayName} after ${fmtDate(r.trialEnd!)}.`,
              heading: 'Your trial ends soon',
              paragraphs: [
                `${r.business.name} is on a free ${r.plan.displayName} trial until ${fmtDate(r.trialEnd!)}. After that it moves to the Free plan unless you choose a plan.`,
              ],
              actions: [
                {
                  label: `Keep ${r.plan.displayName}`,
                  url: this.billingUrl(r.business),
                },
              ],
            },
          };
        },
        now,
      );
      if (result === 'sent' || result === 'suppressed') n++;
    }
    return n;
  }

  /** Hourly: scheduled notices, then anything deferred by the caps. */
  @Cron(CronExpression.EVERY_HOUR)
  @CronLock('billing:notices', { ttlMs: 30 * 60 * 1000 })
  async runScheduledNotices(now = new Date()): Promise<number> {
    const sent = (await this.trialNotices(now)) + (await this.compNotices(now));
    if (sent > 0)
      this.logger.log(`Billing notices: ${sent} delivered or suppressed`);
    return sent;
  }
}
