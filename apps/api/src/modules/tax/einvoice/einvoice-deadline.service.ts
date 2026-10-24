import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  EINVOICE_OPEN_STATUSES,
  einvoiceDeadlineOf,
  einvoiceDeadlineSettingsOf,
  einvoiceWindowStart,
  type EinvoiceAatoBand,
  type EinvoiceDeadlineSettings,
  type EinvoiceDeadlineStage,
} from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma';
import { MailService } from 'src/modules/mail';
import { INVOICED_PAYMENT_STATUSES } from 'src/lib/payments';
import { INVOICE_TIME_SQL } from 'src/lib/reporting/sql';
import { EMAIL_COPY } from 'src/lib/i18n/email-copy';
import { pick } from 'src/lib/i18n/locale';
import { loadStaffLocales } from 'src/lib/i18n/recipients';
import { primaryFrontendUrl } from 'src/lib/common/utils/frontend-url.util';
import {
  formatDateOnlyInTz,
  parseDateOnlyInTz,
} from 'src/lib/common/utils/date.util';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { TaxService } from '../tax.service';
import { loadBuyers } from '../utils/return-data';

/**
 * TAX-3: the e-invoice IRN reporting deadline (docs/tax/einvoice-deadline.md).
 *
 * No IRP/GSP is integrated (foundations-plan §9: alert only), so this never
 * generates an IRN. It
 * 1. classifies: a B2B order (its customer's tax id is a valid GSTIN, as the
 *    GSTR-1 B2B table reads it) of a business the 30-day limit applies to
 *    gets `einvoice_status = 'pending'`; a `pending` one that lost its GSTIN
 *    buyer goes back to NULL. Devices read the stamp from the order copy;
 * 2. flags: issued invoices still `pending`/`failed` whose tax point
 *    (`COALESCE(supplied_at, invoiced_at, created_at)`, business calendar)
 *    is inside the warning window or past the deadline;
 * 3. notifies each owner once per (invoice, stage) in their language;
 * 4. records the IRN the owner got from the portal (`registered`).
 *
 * The stamp is written with raw SQL so `orders.updated_at` (the till's
 * `expectedUpdatedAt` token) doesn't move under a cashier.
 */

/** One unreported B2B invoice on the list. No buyer, GSTIN or amount. */
export interface EinvoiceDeadlineInvoice {
  orderId: string;
  invoiceNumber: string | null;
  orderNumber: string;
  /** `pending` | `failed` */
  status: string;
  taxDate: string;
  lastDay: string;
  daysLeft: number;
  stage: EinvoiceDeadlineStage;
}

export interface EinvoiceDeadlineSummary {
  /** The 30-day limit applies (e-invoicing on, AATO ₹10 crore or more). */
  applies: boolean;
  aatoBand: EinvoiceAatoBand | null;
  reportingDeadlineDays: number;
  warnAfterDays: number;
  /** The business-calendar day these figures are for. */
  today: string;
  /** Inside the warning window, still reportable: the badge. */
  warn: number;
  /** Past the deadline (the portal refuses them). */
  expired: number;
  /** Every unreported B2B invoice in the window (incl. `ok`). */
  pending: number;
  /** Most urgent first; at most {@link LIST_LIMIT}. */
  invoices: EinvoiceDeadlineInvoice[];
}

export interface ClassifyResult {
  stamped: number;
  cleared: number;
}

export interface ScanResult extends ClassifyResult {
  warn: number;
  expired: number;
  /** Owners emailed this run (a newly crossed stage). */
  notified: number;
}

const LIST_LIMIT = 200;
/** Orders looked at per classification pass. */
const CLASSIFY_LIMIT = 20_000;
const IRN_PATTERN = /^[0-9a-f]{64}$/;
const OWNER_ROLES = [USER_ROLES.RESTAURANT_OWNER, USER_ROLES.FRANCHISE_OWNER];
/** `notice_deliveries.notice_key` prefix (excluded from the billing caps). */
export const EINVOICE_NOTICE_PREFIX = 'einvoice:';

interface Business {
  id: string;
  name: string;
  type: string;
  slug: string;
  timezone: string;
}

interface Candidate {
  id: string;
  customer_id: string;
  einvoice_status: string | null;
}

interface FlagRow {
  id: string;
  invoice_number: string | null;
  order_number: string;
  einvoice_status: string;
  tax_point: Date;
}

@Injectable()
export class EinvoiceDeadlineService {
  private readonly logger = new Logger(EinvoiceDeadlineService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly taxService: TaxService,
    @Optional() private readonly mail?: MailService,
  ) {}

  async settings(businessId: string): Promise<EinvoiceDeadlineSettings> {
    return einvoiceDeadlineSettingsOf(
      await this.taxService.getSettings(businessId),
    );
  }

  private async business(businessId: string): Promise<Business> {
    const b = await this.prisma.business.findUnique({
      where: { id: businessId },
      select: { id: true, name: true, type: true, slug: true, timezone: true },
    });
    if (!b) throw new NotFoundException('Business not found');
    return { ...b, timezone: b.timezone || 'Asia/Kolkata' };
  }

  // ── 1. Classify ────────────────────────────────────────────────────────

  /**
   * Stamp B2B orders `pending` (and un-stamp ones no longer B2B) among the
   * business's orders with a customer, either touched since `since` (the
   * hourly pass, so a till sees an open B2B order as such) or with a tax
   * point from `taxPointFrom` (the daily pass over the deadline window).
   */
  async classify(
    businessId: string,
    scope: { since: Date } | { taxPointFrom: Date },
  ): Promise<ClassifyResult> {
    const window =
      'since' in scope
        ? Prisma.sql`o.updated_at >= ${scope.since}`
        : Prisma.sql`${INVOICE_TIME_SQL} >= ${scope.taxPointFrom}`;
    const rows = await this.prisma.$queryRaw<Candidate[]>(Prisma.sql`
      SELECT o.id, o.customer_id, o.einvoice_status
      FROM orders o
      WHERE o.business_id = ${businessId}
        AND o.deleted_at IS NULL
        AND o.customer_id IS NOT NULL
        AND o.irn IS NULL
        AND o.tax_regime <> 'ecom_9_5'
        AND (o.einvoice_status IS NULL OR o.einvoice_status = 'pending')
        AND ${window}
      ORDER BY o.created_at DESC
      LIMIT ${CLASSIFY_LIMIT}`);
    if (rows.length === 0) return { stamped: 0, cleared: 0 };
    const buyers = await loadBuyers(
      this.prisma,
      businessId,
      rows.map((r) => r.customer_id),
    );
    const b2b = (r: Candidate) => !!buyers.get(r.customer_id)?.gstin;
    const toStamp = rows
      .filter((r) => r.einvoice_status === null && b2b(r))
      .map((r) => r.id);
    const toClear = rows
      .filter((r) => r.einvoice_status === 'pending' && !b2b(r))
      .map((r) => r.id);
    const stamped = toStamp.length
      ? await this.prisma.$executeRaw(Prisma.sql`
          UPDATE orders SET einvoice_status = 'pending'
          WHERE business_id = ${businessId}
            AND id IN (${Prisma.join(toStamp)})
            AND einvoice_status IS NULL AND irn IS NULL`)
      : 0;
    const cleared = toClear.length
      ? await this.prisma.$executeRaw(Prisma.sql`
          UPDATE orders SET einvoice_status = NULL
          WHERE business_id = ${businessId}
            AND id IN (${Prisma.join(toClear)})
            AND einvoice_status = 'pending' AND irn IS NULL`)
      : 0;
    return { stamped, cleared };
  }

  // ── 2. Flag ────────────────────────────────────────────────────────────

  /**
   * The Finance › GST badge and list: issued invoices stamped
   * `pending`/`failed` with a tax point inside the window (the deadline plus
   * 30 days of grace for the missed ones), read in the business calendar.
   * Below the threshold (or e-invoicing off) it is always empty.
   */
  async summary(
    businessId: string,
    now: Date = new Date(),
  ): Promise<EinvoiceDeadlineSummary> {
    const [settings, biz] = await Promise.all([
      this.settings(businessId),
      this.business(businessId),
    ]);
    return this.summaryFor(biz, settings, now);
  }

  private async summaryFor(
    biz: Business,
    settings: EinvoiceDeadlineSettings,
    now: Date,
  ): Promise<EinvoiceDeadlineSummary> {
    return (await this.compute(biz, settings, now)).summary;
  }

  /** The summary (its list cut to {@link LIST_LIMIT}) and every row. */
  private async compute(
    biz: Business,
    settings: EinvoiceDeadlineSettings,
    now: Date,
  ): Promise<{
    summary: EinvoiceDeadlineSummary;
    all: EinvoiceDeadlineInvoice[];
  }> {
    const today = formatDateOnlyInTz(now, biz.timezone);
    const base: EinvoiceDeadlineSummary = {
      applies: settings.applies,
      aatoBand: settings.aatoBand,
      reportingDeadlineDays: settings.reportingDeadlineDays,
      warnAfterDays: settings.warnAfterDays,
      today,
      warn: 0,
      expired: 0,
      pending: 0,
      invoices: [],
    };
    if (!settings.applies) return { summary: base, all: [] };
    const from = parseDateOnlyInTz(
      einvoiceWindowStart(today, settings),
      biz.timezone,
    );
    const rows = await this.prisma.$queryRaw<FlagRow[]>(Prisma.sql`
      SELECT o.id, o.invoice_number, o.order_number, o.einvoice_status,
             ${INVOICE_TIME_SQL} AS tax_point
      FROM orders o
      WHERE o.business_id = ${biz.id}
        AND o.deleted_at IS NULL
        AND o.tax_regime <> 'ecom_9_5'
        AND o.einvoice_status IN (${Prisma.join([...EINVOICE_OPEN_STATUSES])})
        AND (o.invoice_number IS NOT NULL
             OR o.payment_status IN (${Prisma.join([...INVOICED_PAYMENT_STATUSES])}))
        AND ${INVOICE_TIME_SQL} >= ${from}
        AND ${INVOICE_TIME_SQL} <= ${now}
      ORDER BY tax_point ASC
      LIMIT ${CLASSIFY_LIMIT}`);
    const invoices = rows.map((r): EinvoiceDeadlineInvoice => {
      const d = einvoiceDeadlineOf(
        formatDateOnlyInTz(new Date(r.tax_point), biz.timezone),
        today,
        settings,
      );
      return {
        orderId: r.id,
        invoiceNumber: r.invoice_number,
        orderNumber: r.order_number,
        status: r.einvoice_status,
        taxDate: d.taxDate,
        lastDay: d.lastDay,
        daysLeft: d.daysLeft,
        stage: d.stage,
      };
    });
    const rank = (s: EinvoiceDeadlineStage) =>
      s === 'warn' ? 0 : s === 'expired' ? 1 : 2;
    invoices.sort(
      (a, b) => rank(a.stage) - rank(b.stage) || a.daysLeft - b.daysLeft,
    );
    return {
      summary: {
        ...base,
        warn: invoices.filter((i) => i.stage === 'warn').length,
        expired: invoices.filter((i) => i.stage === 'expired').length,
        pending: invoices.length,
        invoices: invoices.slice(0, LIST_LIMIT),
      },
      all: invoices,
    };
  }

  // ── 3. Daily scan + notify ─────────────────────────────────────────────

  /**
   * The daily pass for one business: classify the window, flag, and email
   * each owner the (invoice, stage) pairs they haven't been told about.
   * Idempotent: a pair is claimed in `notice_deliveries` before sending
   * (`einvoice:<orderId>:<stage>`, per owner), and a failed send releases
   * its claims so the next run retries.
   */
  async scanBusiness(
    businessId: string,
    now: Date = new Date(),
  ): Promise<ScanResult> {
    const [settings, biz] = await Promise.all([
      this.settings(businessId),
      this.business(businessId),
    ]);
    const empty = { stamped: 0, cleared: 0, warn: 0, expired: 0, notified: 0 };
    if (!settings.applies) return empty;
    const today = formatDateOnlyInTz(now, biz.timezone);
    const classified = await this.classify(businessId, {
      taxPointFrom: parseDateOnlyInTz(
        einvoiceWindowStart(today, settings),
        biz.timezone,
      ),
    });
    const { summary: s, all } = await this.compute(biz, settings, now);
    const flagged = all.filter((i) => i.stage !== 'ok');
    let notified = 0;
    if (flagged.length > 0) {
      notified = await this.notifyOwners(biz, s, flagged, now);
    }
    return { ...classified, warn: s.warn, expired: s.expired, notified };
  }

  private async notifyOwners(
    biz: Business,
    summary: EinvoiceDeadlineSummary,
    flagged: EinvoiceDeadlineInvoice[],
    now: Date,
  ): Promise<number> {
    const mail = this.mail;
    if (!mail) return 0;
    const owners = await this.prisma.businessUser.findMany({
      where: {
        businessId: biz.id,
        status: 'active',
        role: { in: OWNER_ROLES },
      },
      select: { userId: true, user: { select: { email: true } } },
    });
    if (owners.length === 0) return 0;
    const locales = await loadStaffLocales(
      this.prisma,
      owners.map((o) => o.userId),
      biz.id,
    );
    const keys = flagged.map(
      (i) => `${EINVOICE_NOTICE_PREFIX}${i.orderId}:${i.stage}`,
    );
    const byKey = new Map(keys.map((k, n) => [k, flagged[n]]));
    let sent = 0;
    for (const owner of owners) {
      const email = owner.user?.email;
      if (!email) continue;
      const claimed = await this.claim(owner.userId, biz.id, keys);
      if (claimed.length === 0) continue;
      const fresh = claimed
        .map((k) => byKey.get(k))
        .filter((i): i is EinvoiceDeadlineInvoice => !!i);
      const warn = fresh.filter((i) => i.stage === 'warn');
      const expired = fresh.filter((i) => i.stage === 'expired');
      const lang = locales.get(owner.userId) ?? 'en';
      const firstLast = warn.length
        ? warn.reduce((a, b) => (a.lastDay <= b.lastDay ? a : b)).lastDay
        : null;
      const copy = pick(EMAIL_COPY, lang).einvoiceDeadline({
        business: biz.name,
        warn: warn.length,
        expired: expired.length,
        lastDay: firstLast ? formatDay(firstLast, lang) : null,
        deadlineDays: summary.reportingDeadlineDays,
        url: `${primaryFrontendUrl()}/${encodeURIComponent(biz.type)}/${encodeURIComponent(biz.slug)}/gst`,
      });
      try {
        const res = await mail.sendNotice(
          email,
          copy,
          lang,
          `einvoice:${biz.id}:${owner.userId}:${summary.today}`,
        );
        await this.prisma.noticeDelivery.updateMany({
          where: { noticeKey: { in: claimed }, userId: owner.userId },
          data: { status: res.suppressed ? 'suppressed' : 'sent', error: null },
        });
        sent += 1;
      } catch (err) {
        // Release the claims: tomorrow's run tries again.
        await this.prisma.noticeDelivery.deleteMany({
          where: { noticeKey: { in: claimed }, userId: owner.userId },
        });
        this.logger.warn(
          `e-invoice deadline email for ${biz.id} failed: ${err instanceof Error ? err.message.split('\n')[0].slice(0, 200) : 'unknown'}`,
        );
      }
    }
    if (sent > 0) {
      this.logger.log(
        `e-invoice deadline: ${biz.id} ${summary.warn} warn, ${summary.expired} expired, ${sent} owner(s) emailed at ${now.toISOString()}`,
      );
    }
    return sent;
  }

  /** Insert the keys this owner doesn't have yet; returns the ones inserted. */
  private async claim(
    userId: string,
    businessId: string,
    keys: string[],
  ): Promise<string[]> {
    if (keys.length === 0) return [];
    const rows = await this.prisma.$queryRaw<{ notice_key: string }[]>(
      Prisma.sql`
        INSERT INTO notice_deliveries (id, notice_key, user_id, business_id, status, error, created_at, updated_at)
        SELECT gen_random_uuid(), k, ${userId}, ${businessId}, 'failed', 'claimed', now(), now()
        FROM unnest(${keys}::text[]) AS k
        ON CONFLICT (notice_key, user_id) DO NOTHING
        RETURNING notice_key`,
    );
    return rows.map((r) => r.notice_key);
  }

  // ── 4. Record the portal's IRN ─────────────────────────────────────────

  /**
   * The owner reported the invoice on the e-invoice portal and records its
   * IRN here: `registered`, so the alert stops. Only an issued invoice
   * waiting for one (`pending`/`failed`) takes it.
   */
  async recordIrn(
    businessId: string,
    orderId: string,
    input: { irn: string; ackNo?: string | null },
    userId: string,
  ): Promise<{ id: string; irn: string; einvoiceStatus: 'registered' }> {
    const irn = String(input.irn ?? '')
      .trim()
      .toLowerCase();
    if (!IRN_PATTERN.test(irn)) {
      throw new BadRequestException({
        code: 'EINVOICE_IRN_INVALID',
        message:
          'An IRN is the 64-character code the e-invoice portal returns. Copy it from the portal.',
      });
    }
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, businessId, deletedAt: null },
      select: {
        id: true,
        irn: true,
        einvoiceStatus: true,
        invoiceNumber: true,
        paymentStatus: true,
      },
    });
    if (!order) throw new NotFoundException('Order not found');
    // A retry of a recording that worked answers the same.
    if (order.irn === irn && order.einvoiceStatus === 'registered') {
      return { id: orderId, irn, einvoiceStatus: 'registered' };
    }
    const invoiced =
      !!order.invoiceNumber ||
      (INVOICED_PAYMENT_STATUSES as readonly string[]).includes(
        order.paymentStatus,
      );
    if (
      !invoiced ||
      order.irn ||
      !(EINVOICE_OPEN_STATUSES as readonly string[]).includes(
        order.einvoiceStatus ?? '',
      )
    ) {
      throw new ConflictException({
        code: 'EINVOICE_NOT_B2B_INVOICE',
        message:
          'This order is not an invoice waiting for an IRN (not issued yet, already reported, or not a B2B invoice).',
      });
    }
    // One IRN, one document: another invoice's IRN pasted here is refused.
    const taken = await this.prisma.order.findFirst({
      where: { businessId, irn, id: { not: orderId } },
      select: { id: true },
    });
    if (taken) {
      throw new ConflictException({
        code: 'EINVOICE_IRN_INVALID',
        message:
          'This IRN is already recorded on another invoice. Check you copied the right one.',
      });
    }
    const updated = await this.prisma.$transaction(async (tx) => {
      const n = await tx.$executeRaw(Prisma.sql`
        UPDATE orders
        SET irn = ${irn}, irn_generated_at = now(), einvoice_status = 'registered'
        WHERE id = ${orderId} AND business_id = ${businessId}
          AND irn IS NULL
          AND einvoice_status IN (${Prisma.join([...EINVOICE_OPEN_STATUSES])})`);
      if (n === 0) return false;
      await tx.auditLog.create({
        data: {
          businessId,
          userId,
          action: 'tax.einvoice_irn_recorded',
          resource: 'order',
          resourceId: orderId,
          details: {
            orderId,
            ackNo: input.ackNo?.trim().slice(0, 32) || null,
          } as object,
        },
      });
      return true;
    });
    if (!updated) {
      throw new ConflictException({
        code: 'EINVOICE_NOT_B2B_INVOICE',
        message: 'This invoice was updated meanwhile. Reload and try again.',
      });
    }
    return { id: orderId, irn, einvoiceStatus: 'registered' };
  }
}

/** `2026-10-30` → `30 Oct 2026` in the recipient's date words. */
function formatDay(day: string, lang: string): string {
  const [y, m, d] = day.split('-').map(Number);
  try {
    return new Intl.DateTimeFormat(`${lang}-IN`, {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(new Date(Date.UTC(y, m - 1, d)));
  } catch {
    return day;
  }
}
