import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  canDeleteEstimate,
  canEditEstimate,
  canMoveEstimate,
  compactInvoicePrefix,
  counterSaleRule,
  defaultValidUntil,
  DEFAULT_ESTIMATE_PREFIX,
  ESTIMATE_DEFAULT_VALIDITY_DAYS,
  ESTIMATE_MAX_VALIDITY_DAYS,
  ESTIMATE_NOTES_MAX,
  addDaysToDate,
  effectiveEstimateStatus,
  estimateNumber,
  estimatePrefixClashes,
  type EstimateManualStatus,
  type EstimatePrefix,
  type EstimateStatusText,
  type FinancialYearLabel,
} from '@ocopus/domain';
import { AuditLogService } from 'src/lib/common';
import { formatDateOnlyInTz } from 'src/lib/common/utils/date.util';
import { storeTimeZone } from 'src/lib/common/utils/store-hours.util';
import { scrubContactDetails } from 'src/lib/common/utils';
import { sealText } from 'src/lib/crypto';
import { PrismaService } from 'src/modules/prisma';
import { OrderService } from 'src/modules/order';
import { financialYearFor, resolveTaxSettings } from 'src/modules/tax';
import type {
  CreateEstimateDto,
  EstimateDetailDto,
  EstimateListQueryDto,
  EstimateListResponseDto,
  EstimatePriceResponseDto,
  EstimateSettingsResponseDto,
  PriceEstimateDto,
  UpdateEstimateDto,
  UpdateEstimateSettingsDto,
} from './dto/estimate.dto';
import {
  normalizeDiscount,
  normalizeLines,
  pricedEstimate,
  quoteRequest,
  type StoredEstimateLine,
  type StoredEstimatePricing,
} from './estimate-pricing';
import {
  abilitiesOf,
  dateKey,
  dateValue,
  detailOf,
  ESTIMATE_SELECT,
  isManager,
  isStaff,
  seesAllEstimates,
  summaryOf,
  type BusinessKey,
  type CustomerKey,
  type CustomerLite,
  type EstimateActor,
  type EstimateKey,
  type FreeText,
  type MessageText,
  type SealedText,
  type UserKey,
  type EstimateRow,
} from './estimate-present';
import { listFunnel, listWhere } from './estimate-list-query';

type Tx = Prisma.TransactionClient;

/** The business row every estimate write reads. */
const BUSINESS_SELECT = {
  timezone: true,
  currency: true,
  settings: true,
  address: true,
} as const;

interface Settings {
  validityDays: number;
  prefix: string;
  staffCanCreate: boolean;
}

const DEFAULT_SETTINGS: Settings = {
  validityDays: ESTIMATE_DEFAULT_VALIDITY_DAYS,
  prefix: DEFAULT_ESTIMATE_PREFIX,
  staffCanCreate: false,
};

export const estimateNotFound = () =>
  new NotFoundException({
    code: 'ESTIMATE_NOT_FOUND',
    message: 'That estimate was not found.',
  });

export const statusInvalid = (
  from: EstimateStatusText,
  to: EstimateStatusText,
  message: MessageText,
) =>
  new ConflictException({
    code: 'ESTIMATE_STATUS_INVALID',
    message,
    details: { from, to },
  });

const invalid = (message: MessageText) =>
  new BadRequestException({ code: 'ESTIMATE_INVALID', message });

const staffDisabled = () =>
  new ForbiddenException({
    code: 'ESTIMATE_STAFF_DISABLED',
    message:
      'Making estimates is for managers here. A manager can allow it in Settings › Estimates.',
  });

/** Free text kept on an estimate: trimmed, contact details scrubbed, sealed. */
function sealedText(v: FreeText | null | undefined): SealedText | null {
  const t = v?.trim();
  return t
    ? sealText(scrubContactDetails(t, ESTIMATE_NOTES_MAX), { untrusted: true })
    : null;
}

/** Only a name: no contact details, trimmed and sealed (a person's name). */
function sealedName(v: FreeText | null | undefined): SealedText | null {
  const t = v ? scrubContactDetails(v).trim() : '';
  return t ? sealText(t, { untrusted: true }) : null;
}

/**
 * RX-70: estimates / quotations (Orders › Estimates). Pricing is the till's
 * own (`OrderService.quoteOrder` + the shared engine); nothing here posts
 * stock, GST, books, invoice numbers or loyalty. Conversion and sharing
 * live in their own services.
 */
@Injectable()
export class EstimateService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly orders: OrderService,
    private readonly audit: AuditLogService,
  ) {}

  // ── Settings ─────────────────────────────────────────────────────────

  async settingsOf(businessId: BusinessKey): Promise<Settings> {
    const row = await this.prisma.estimateSettings.findFirst({
      where: { businessId },
      select: { validityDays: true, prefix: true, staffCanCreate: true },
    });
    return row ?? DEFAULT_SETTINGS;
  }

  async getSettings(
    businessId: BusinessKey,
  ): Promise<EstimateSettingsResponseDto> {
    const [settings, business] = await Promise.all([
      this.settingsOf(businessId),
      this.business(businessId),
    ]);
    const fy = this.financialYear(business);
    const counter = await this.prisma.estimateCounter.findFirst({
      where: { businessId, financialYear: fy },
      select: { lastNumber: true },
    });
    return {
      ...settings,
      nextNumber: estimateNumber(
        settings.prefix,
        fy,
        (counter?.lastNumber ?? 0) + 1,
      ),
    };
  }

  async updateSettings(
    businessId: BusinessKey,
    dto: UpdateEstimateSettingsDto,
    actor: EstimateActor,
  ): Promise<EstimateSettingsResponseDto> {
    const current = await this.settingsOf(businessId);
    const next: Settings = {
      validityDays: dto.validityDays ?? current.validityDays,
      prefix: (dto.prefix ?? current.prefix).toUpperCase(),
      staffCanCreate: dto.staffCanCreate ?? current.staffCanCreate,
    };
    const business = await this.business(businessId);
    const invoicePrefix = compactInvoicePrefix(
      resolveTaxSettings(business).invoicePrefix,
    );
    if (estimatePrefixClashes(next.prefix, invoicePrefix)) {
      throw new BadRequestException({
        code: 'ESTIMATE_PREFIX_INVALID',
        message: `Use a prefix other than your invoice prefix (${invoicePrefix}), so an estimate never looks like an invoice.`,
      });
    }
    await this.prisma.estimateSettings.upsert({
      where: { businessId },
      create: { businessId, ...next, updatedBy: actor.userId },
      update: { ...next, updatedBy: actor.userId },
    });
    await this.audit.create(
      businessId,
      actor.userId,
      'estimate.settings_updated',
      'estimate_settings',
      businessId,
      { ...next },
      actor.context,
    );
    return this.getSettings(businessId);
  }

  // ── Reads ────────────────────────────────────────────────────────────

  private business(businessId: BusinessKey) {
    return this.prisma.business
      .findUnique({ where: { id: businessId }, select: BUSINESS_SELECT })
      .then((b) => {
        if (!b) throw estimateNotFound();
        return b;
      });
  }

  private financialYear(business: {
    settings: unknown;
    currency: string | null;
    address: unknown;
    timezone: string | null;
  }): string {
    const tax = resolveTaxSettings(business);
    return financialYearFor(
      tax.financialYearStart,
      new Date(),
      storeTimeZone(business.timezone),
    );
  }

  /** The business's calendar date (YYYY-MM-DD) in its own time zone. */
  async today(businessId: BusinessKey): Promise<string> {
    const b = await this.prisma.business.findUnique({
      where: { id: businessId },
      select: { timezone: true },
    });
    return formatDateOnlyInTz(new Date(), storeTimeZone(b?.timezone));
  }

  /**
   * The order type a conversion opens: a counter sale (no kitchen, paid
   * when the customer pays) where the counter takes open bills; else
   * takeaway (a business type whose counter sells only instantly).
   */
  async conversionOrderType(
    businessId: BusinessKey,
  ): Promise<'counter' | 'takeaway'> {
    const b = await this.prisma.business.findUnique({
      where: { id: businessId },
      select: { type: true },
    });
    return counterSaleRule(b?.type) === 'open' ? 'counter' : 'takeaway';
  }

  /**
   * MANAGER+ and the accountant reach the business's estimates; anyone else
   * (STAFF, or a role this doesn't know) only the ones they made.
   */
  private scope(businessId: BusinessKey, actor: EstimateActor) {
    return {
      businessId,
      ...(!seesAllEstimates(actor.role) && { createdBy: actor.userId }),
    };
  }

  /** The estimate, or the one 404 (another business's, another STAFF's). */
  async owned(
    businessId: BusinessKey,
    actor: EstimateActor,
    id: EstimateKey,
  ): Promise<EstimateRow> {
    const row = await this.prisma.estimate.findFirst({
      where: { id, ...this.scope(businessId, actor) },
      select: ESTIMATE_SELECT,
    });
    if (!row) throw estimateNotFound();
    return row;
  }

  async customersOf(
    businessId: BusinessKey,
    ids: readonly (string | null)[],
  ): Promise<Map<string, CustomerLite>> {
    const unique = [...new Set(ids.filter((i): i is string => !!i))];
    if (unique.length === 0) return new Map();
    const rows = await this.prisma.customer.findMany({
      where: { businessId, id: { in: unique } },
      select: { id: true, name: true, phoneLast4: true },
    });
    return new Map(rows.map((r) => [r.id, r]));
  }

  private async orderLink(businessId: BusinessKey, orderId: string | null) {
    if (!orderId) return null;
    const o = await this.prisma.order.findFirst({
      where: { id: orderId, businessId },
      select: { id: true, orderNumber: true, status: true },
    });
    return o ?? null;
  }

  async detail(
    businessId: BusinessKey,
    actor: EstimateActor,
    row: EstimateRow,
  ): Promise<EstimateDetailDto> {
    const [today, customers, order, settings] = await Promise.all([
      this.today(businessId),
      this.customersOf(businessId, [row.customerId]),
      this.orderLink(businessId, row.convertedOrderId),
      this.settingsOf(businessId),
    ]);
    return detailOf(row, {
      today,
      customers,
      order,
      can: abilitiesOf(actor, settings.staffCanCreate),
    });
  }

  async get(
    businessId: BusinessKey,
    actor: EstimateActor,
    id: EstimateKey,
  ): Promise<EstimateDetailDto> {
    return this.detail(
      businessId,
      actor,
      await this.owned(businessId, actor, id),
    );
  }

  async list(
    businessId: BusinessKey,
    actor: EstimateActor,
    q: EstimateListQueryDto,
  ): Promise<EstimateListResponseDto> {
    const [today, settings, business] = await Promise.all([
      this.today(businessId),
      this.settingsOf(businessId),
      this.business(businessId),
    ]);
    const scope = this.scope(businessId, actor);
    const where = listWhere(scope, q, today);
    const [rows, total] = await Promise.all([
      this.prisma.estimate.findMany({
        where,
        select: ESTIMATE_SELECT,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: q.limit ?? 25,
        skip: q.offset ?? 0,
      }),
      this.prisma.estimate.count({ where }),
    ]);
    const can = abilitiesOf(actor, settings.staffCanCreate);
    const [customers, funnel] = await Promise.all([
      this.customersOf(
        businessId,
        rows.map((r) => r.customerId),
      ),
      listFunnel(this.prisma, scope, today, can.seeTotals),
    ]);
    return {
      estimates: rows.map((r) => summaryOf(r, today, customers)),
      total,
      today,
      currency: business.currency ?? 'INR',
      funnel,
      can,
    };
  }

  // ── Pricing ──────────────────────────────────────────────────────────

  /** STAFF may write (and share) only when the business allows it. */
  async assertMayWrite(
    businessId: BusinessKey,
    actor: EstimateActor,
  ): Promise<void> {
    if (isManager(actor.role)) return;
    const settings = await this.settingsOf(businessId);
    if (!(isStaff(actor.role) && settings.staffCanCreate)) {
      throw staffDisabled();
    }
  }

  private async assertCustomer(
    businessId: BusinessKey,
    customerId: CustomerKey | null | undefined,
  ): Promise<void> {
    if (!customerId) return;
    const c = await this.prisma.customer.findFirst({
      where: { id: customerId, businessId, erasedAt: null, status: 'active' },
      select: { id: true },
    });
    if (!c) throw invalid('That customer was not found.');
  }

  /** The lines priced now by the till's own engine (no writes). */
  async priceLines(
    businessId: BusinessKey,
    actor: EstimateActor,
    p: {
      lines: StoredEstimateLine[];
      discount: { type: 'percentage' | 'fixed'; value: number } | null;
      customerId: string | null;
    },
  ): Promise<StoredEstimatePricing & { currency: string }> {
    const quote = quoteRequest(p.lines, p.discount, p.customerId);
    const result = await this.orders.quoteOrder(
      businessId,
      quote.dto,
      { userId: actor.userId, role: actor.role },
      quote.extra,
    );
    return {
      ...pricedEstimate(p.lines, quote, result),
      currency: result.currency,
    };
  }

  async price(
    businessId: BusinessKey,
    actor: EstimateActor,
    dto: PriceEstimateDto,
  ): Promise<EstimatePriceResponseDto> {
    await this.assertMayWrite(businessId, actor);
    await this.assertCustomer(businessId, dto.customerId);
    return this.priceLines(businessId, actor, {
      lines: normalizeLines(dto.lines),
      discount: normalizeDiscount(dto.discount),
      customerId: dto.customerId ?? null,
    });
  }

  // ── Writes ───────────────────────────────────────────────────────────

  private checkDates(issuedOn: string, validUntil: string, today: string) {
    if (validUntil < issuedOn) {
      throw invalid('The estimate can’t be valid until before its own date.');
    }
    if (validUntil > addDaysToDate(issuedOn, ESTIMATE_MAX_VALIDITY_DAYS)) {
      throw invalid('An estimate is valid for at most a year.');
    }
    if (issuedOn > addDaysToDate(today, 1)) {
      throw invalid('An estimate can’t be dated in the future.');
    }
  }

  private checkParty(customerId?: string | null, walkInName?: string | null) {
    if (customerId && walkInName?.trim()) {
      throw invalid('Pick a customer or type a walk-in name, not both.');
    }
  }

  /** The next number in the estimate series, inside `tx` (gap-free per FY). */
  private async nextNumber(
    tx: Tx,
    businessId: BusinessKey,
    prefix: EstimatePrefix,
    fy: FinancialYearLabel,
  ): Promise<string> {
    const counter = await tx.estimateCounter.upsert({
      where: { businessId_financialYear: { businessId, financialYear: fy } },
      update: { lastNumber: { increment: 1 } },
      create: { businessId, financialYear: fy, lastNumber: 1 },
      select: { lastNumber: true },
    });
    return estimateNumber(prefix, fy, counter.lastNumber);
  }

  private totalsColumns(pricing: StoredEstimatePricing) {
    const t = pricing.totals;
    return {
      subtotal: t.gross,
      discountTotal: (Number(t.lineDiscounts) + Number(t.billDiscount)).toFixed(
        2,
      ),
      taxTotal: t.tax,
      total: t.total,
    };
  }

  async create(
    businessId: BusinessKey,
    actor: EstimateActor,
    dto: CreateEstimateDto,
  ): Promise<EstimateDetailDto> {
    await this.assertMayWrite(businessId, actor);
    this.checkParty(dto.customerId, dto.walkInName);
    await this.assertCustomer(businessId, dto.customerId);
    const [settings, business, today] = await Promise.all([
      this.settingsOf(businessId),
      this.business(businessId),
      this.today(businessId),
    ]);
    const issuedOn = dto.issuedOn ?? today;
    const validUntil =
      dto.validUntil ?? defaultValidUntil(issuedOn, settings.validityDays);
    this.checkDates(issuedOn, validUntil, today);
    const lines = normalizeLines(dto.lines);
    const discount = normalizeDiscount(dto.discount);
    const customerId = dto.customerId ?? null;
    // Priced before the transaction: the quote is reads only.
    const pricing = await this.priceLines(businessId, actor, {
      lines,
      discount,
      customerId,
    });
    const fy = this.financialYear(business);
    const row = await this.prisma.$transaction(async (tx) => {
      const number = await this.nextNumber(tx, businessId, settings.prefix, fy);
      return tx.estimate.create({
        data: {
          businessId,
          number,
          financialYear: fy,
          status: 'draft',
          customerId,
          walkInName: customerId ? null : sealedName(dto.walkInName),
          issuedOn: dateValue(issuedOn),
          validUntil: dateValue(validUntil),
          notes: sealedText(dto.notes),
          lines: lines as unknown as Prisma.InputJsonValue,
          discount: discount ?? Prisma.DbNull,
          pricing: {
            lines: pricing.lines,
            totals: pricing.totals,
          } as unknown as Prisma.InputJsonValue,
          currency: pricing.currency,
          ...this.totalsColumns(pricing),
          createdBy: actor.userId,
        },
        select: ESTIMATE_SELECT,
      });
    });
    await this.audit.create(
      businessId,
      actor.userId,
      'estimate.created',
      'estimate',
      row.id,
      {
        number: row.number,
        customerId,
        lines: lines.length,
        total: pricing.totals.total,
      },
      actor.context,
    );
    return this.detail(businessId, actor, row);
  }

  /** The fields an edit changes, the lines repriced when anything priced moved. */
  private async editOf(
    businessId: BusinessKey,
    actor: EstimateActor,
    row: EstimateRow,
    dto: UpdateEstimateDto,
  ) {
    const customerId =
      dto.customerId === undefined ? row.customerId : dto.customerId || null;
    const walkIn =
      dto.walkInName === undefined ? undefined : dto.walkInName || null;
    this.checkParty(customerId, walkIn ?? null);
    if (dto.customerId) await this.assertCustomer(businessId, dto.customerId);
    const lines =
      dto.lines === undefined
        ? (row.lines as unknown as StoredEstimateLine[])
        : normalizeLines(dto.lines);
    const discount =
      dto.discount === undefined
        ? (row.discount as {
            type: 'percentage' | 'fixed';
            value: number;
          } | null)
        : normalizeDiscount(dto.discount);
    const pricing = await this.priceLines(businessId, actor, {
      lines,
      discount,
      customerId,
    });
    return { customerId, walkIn, lines, discount, pricing };
  }

  /** Lines and terms change only while draft, sent or expired. */
  private assertEditable(row: EstimateRow, today: string): void {
    const shown = effectiveEstimateStatus(
      row.status,
      dateKey(row.validUntil),
      today,
    );
    if (canEditEstimate(row.status, shown === 'expired')) return;
    throw statusInvalid(
      row.status,
      row.status,
      'This estimate can’t be changed any more.',
    );
  }

  /** The update's columns: the party, dates, notes, lines and the new pricing. */
  private editData(
    row: EstimateRow,
    dto: UpdateEstimateDto,
    e: Awaited<ReturnType<EstimateService['editOf']>>,
    p: { issuedOn: string; validUntil: string; userId: string },
  ): Prisma.EstimateUpdateManyMutationInput {
    const walkIn = e.customerId
      ? { walkInName: null }
      : e.walkIn !== undefined && { walkInName: sealedName(e.walkIn) };
    return {
      customerId: e.customerId,
      ...walkIn,
      issuedOn: dateValue(p.issuedOn),
      validUntil: dateValue(p.validUntil),
      ...(dto.notes !== undefined && { notes: sealedText(dto.notes) }),
      lines: e.lines as unknown as Prisma.InputJsonValue,
      discount: e.discount ?? Prisma.DbNull,
      pricing: {
        lines: e.pricing.lines,
        totals: e.pricing.totals,
      } as unknown as Prisma.InputJsonValue,
      currency: e.pricing.currency,
      ...this.totalsColumns(e.pricing),
      updatedBy: p.userId,
      // An accepted estimate whose terms change goes back to the customer.
      ...(row.status === 'accepted' && { status: 'sent', acceptedAt: null }),
    };
  }

  async update(
    businessId: BusinessKey,
    actor: EstimateActor,
    id: EstimateKey,
    dto: UpdateEstimateDto,
  ): Promise<EstimateDetailDto> {
    await this.assertMayWrite(businessId, actor);
    const row = await this.owned(businessId, actor, id);
    const today = await this.today(businessId);
    this.assertEditable(row, today);
    const issuedOn = dto.issuedOn ?? dateKey(row.issuedOn);
    const validUntil = dto.validUntil ?? dateKey(row.validUntil);
    this.checkDates(issuedOn, validUntil, today);
    const e = await this.editOf(businessId, actor, row, dto);
    // Unchanged since read (a conversion or another edit meanwhile: 409).
    const done = await this.prisma.estimate.updateMany({
      where: { id, businessId, status: row.status, updatedAt: row.updatedAt },
      data: this.editData(row, dto, e, {
        issuedOn,
        validUntil,
        userId: actor.userId,
      }),
    });
    if (done.count !== 1) {
      throw statusInvalid(
        row.status,
        row.status,
        'This estimate changed meanwhile. Reload and try again.',
      );
    }
    await this.audit.create(
      businessId,
      actor.userId,
      'estimate.updated',
      'estimate',
      id,
      { number: row.number, total: e.pricing.totals.total },
      actor.context,
    );
    return this.get(businessId, actor, id);
  }

  /** Mark it sent, accepted or declined (`converted` only by converting). */
  async setStatus(
    businessId: BusinessKey,
    actor: EstimateActor,
    id: EstimateKey,
    to: EstimateManualStatus,
  ): Promise<EstimateDetailDto> {
    await this.assertMayWrite(businessId, actor);
    const row = await this.owned(businessId, actor, id);
    if (!canMoveEstimate(row.status, to)) {
      throw statusInvalid(
        row.status,
        to,
        `A ${row.status} estimate can’t be marked ${to}.`,
      );
    }
    const now = new Date();
    const stamp =
      to === 'sent'
        ? { sentAt: row.sentAt ?? now, declinedAt: null }
        : to === 'accepted'
          ? { acceptedAt: now, declinedAt: null }
          : { declinedAt: now, acceptedAt: null };
    const done = await this.prisma.estimate.updateMany({
      where: { id, businessId, status: row.status },
      data: { status: to, ...stamp, updatedBy: actor.userId },
    });
    if (done.count !== 1) {
      throw statusInvalid(
        row.status,
        to,
        'This estimate changed meanwhile. Reload and try again.',
      );
    }
    await this.audit.create(
      businessId,
      actor.userId,
      `estimate.${to}`,
      'estimate',
      id,
      { number: row.number, from: row.status },
      actor.context,
    );
    return this.get(businessId, actor, id);
  }

  /** Mark a draft sent (sharing it does). Inside the caller's flow, idempotent. */
  async markSent(
    businessId: BusinessKey,
    id: EstimateKey,
    userId: UserKey,
  ): Promise<void> {
    await this.prisma.estimate.updateMany({
      where: { id, businessId, status: 'draft' },
      data: { status: 'sent', sentAt: new Date(), updatedBy: userId },
    });
  }

  async remove(
    businessId: BusinessKey,
    actor: EstimateActor,
    id: EstimateKey,
  ): Promise<{ deleted: boolean }> {
    const row = await this.owned(businessId, actor, id);
    if (!canDeleteEstimate(row.status)) {
      throw statusInvalid(
        row.status,
        'deleted',
        'A converted estimate stays with its order.',
      );
    }
    const done = await this.prisma.estimate.deleteMany({
      where: {
        id,
        businessId,
        convertedOrderId: null,
        status: { not: 'converted' },
      },
    });
    if (done.count !== 1) throw estimateNotFound();
    await this.audit.create(
      businessId,
      actor.userId,
      'estimate.deleted',
      'estimate',
      id,
      { number: row.number, status: row.status },
      actor.context,
    );
    return { deleted: true };
  }
}
