import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  USER_ROLES,
  franchiseRoleAtOutlet,
  promotionRuleProblem,
  type ScheduledPromotionRule,
} from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma';
import { AuditLogService } from 'src/lib/common';
import {
  FRANCHISE_ROLES,
  hqScope,
  recordFranchiseAudit,
} from 'src/lib/franchise';
import { TenantContext } from 'src/lib/tenant';
import { FranchiseService } from 'src/modules/franchise';
import {
  PROMOTION_RULE_SELECT,
  brandSchemeWhere,
  groupOfferRows,
  offerReportSql,
  promotionRuleOf,
  targetOf,
  type OfferRow,
} from 'src/lib/promotions';
import { resolveAnalyticsRange } from 'src/lib/reporting';
import type {
  BrandPromotionsReachDto,
  CreateSchemeDto,
  OfferReportDto,
  OfferReportQueryDto,
  SchemeDto,
  UpdateSchemeDto,
} from './dto';
import {
  brandTargetLabelsSql,
  labelsFor,
  outletTargetLabelsSql,
  readTargetLabels,
  targetIds,
  type TargetLabelMap,
} from './promotion-labels';

const ROW_SELECT = {
  ...PROMOTION_RULE_SELECT,
  businessId: true,
  franchiseId: true,
  active: true,
  version: true,
  updatedAt: true,
} as const satisfies Prisma.PromotionSelect;

type Row = Prisma.PromotionGetPayload<{ select: typeof ROW_SELECT }>;

/** Who owns the scheme being written: an outlet or a brand. */
type Owner = { businessId: string } | { franchiseId: string };

/** The `rule` JSON keys (the kind's figures and the target). */
const FIGURES = [
  'value',
  'buyQty',
  'getQty',
  'getPercent',
  'bundleQty',
  'bundlePrice',
] as const;

/** As many as `loadBusinessPromotions` reads for one owner. */
const MAX_LIVE_SCHEMES = 200;

const notFound = () =>
  new NotFoundException({
    code: 'PROMOTION_NOT_FOUND',
    message: 'That promotion doesn’t exist here.',
  });

/**
 * RX-21: Settings › Promotions (an outlet's own schemes) and brand HQ's
 * schemes (every outlet on the brand catalog).
 *
 * `promotions` is not a tenant model (a brand row is shared by its outlets),
 * so every query here names its owner: an outlet's rows by `business_id`,
 * the brand rows an outlet sees through its catalog head
 * (`businessPromotionsWhere`), HQ's by `franchise_id` after
 * `validateFranchiseAccess`. An outlet can read its brand's schemes but
 * never change them (403 `PROMOTION_BRAND_OWNED`); HQ writes need the
 * RX-36 HQ coverage gate (`assertHqWritable`; pricing v4: Growth+ company,
 * Enterprise network).
 *
 * The order pricing reads schemes through `src/lib/promotions` (the till
 * prices them live; devices get them in the offline pricing kit), never
 * through this service.
 */
@Injectable()
export class PromotionService {
  private readonly logger = new Logger(PromotionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogService,
    private readonly franchises: FranchiseService,
  ) {}

  // ── Outlet ──────────────────────────────────────────────────────────────

  /** The outlet's currency: brand schemes reach it only in that currency. */
  private async currencyOf(businessId: string): Promise<string | null> {
    const b = await this.prisma.business.findUnique({
      where: { id: businessId },
      select: { currency: true },
    });
    return b?.currency ?? null;
  }

  /** The outlet's own schemes (paused ones too) and its brand's, oldest first. */
  async listForBusiness(businessId: string): Promise<SchemeDto[]> {
    const rows = await this.prisma.promotion.findMany({
      where: {
        archivedAt: null,
        OR: [
          { businessId },
          brandSchemeWhere(businessId, await this.currencyOf(businessId)),
        ],
      },
      select: ROW_SELECT,
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: 500,
    });
    // RX-22: the picks' names, inside the catalogs this outlet may read.
    const ids = targetIds(rows.map((r) => promotionRuleOf(r).target));
    const labels = await readTargetLabels(this.prisma, ids, () =>
      outletTargetLabelsSql(businessId, ids),
    );
    return rows.map((r) => PromotionService.view(r, !!r.businessId, labels));
  }

  /**
   * RX-22: the offers report for one outlet: each scheme's bills, units,
   * discount and sales over a period of the business's own days (invoice
   * tax point), per currency. Outlet and brand schemes alike.
   */
  async reportForBusiness(
    businessId: string,
    query: OfferReportQueryDto,
    now: Date = new Date(),
  ): Promise<OfferReportDto> {
    const biz = await this.prisma.business.findUnique({
      where: { id: businessId },
      select: { timezone: true, franchiseId: true },
    });
    const range = resolveAnalyticsRange(
      query,
      biz?.timezone || 'Asia/Kolkata',
      now,
    );
    const rows = await this.prisma.$queryRaw<OfferRow[]>(
      offerReportSql([
        { businessId, window: { start: range.start, end: range.end } },
      ]),
    );
    return {
      from: range.from,
      to: range.to,
      asOf: now.toISOString(),
      money: true,
      currencies: groupOfferRows(rows, {
        money: true,
        brandIds: await this.brandIdsOf(
          rows.map((r) => r.pid),
          biz?.franchiseId ?? null,
        ),
      }),
    };
  }

  /**
   * Which of these scheme ids the outlet's own brand set (the report's scope
   * column). Scoped to its franchise: none without one.
   */
  async brandIdsOf(
    ids: readonly string[],
    franchiseId: string | null,
  ): Promise<Set<string>> {
    const unique = [...new Set(ids)];
    if (unique.length === 0 || !franchiseId) return new Set();
    const rows = await this.prisma.promotion.findMany({
      where: { id: { in: unique }, franchiseId },
      select: { id: true },
    });
    return new Set(rows.map((r) => r.id));
  }

  async createForBusiness(
    businessId: string,
    dto: CreateSchemeDto,
    userId: string,
  ): Promise<SchemeDto> {
    const row = await this.create({ businessId }, dto, userId);
    await this.audit.create(
      businessId,
      userId,
      'promotion.created',
      'promotion',
      row.id,
      { kind: row.kind, name: row.name },
    );
    return PromotionService.view(row, true);
  }

  async updateForBusiness(
    businessId: string,
    id: string,
    dto: UpdateSchemeDto,
    userId: string,
  ): Promise<SchemeDto> {
    const current = await this.outletRow(businessId, id);
    const row = await this.update(current, dto, userId);
    await this.audit.create(
      businessId,
      userId,
      'promotion.updated',
      'promotion',
      id,
      { fields: Object.keys(dto), version: row.version },
    );
    return PromotionService.view(row, true);
  }

  async archiveForBusiness(
    businessId: string,
    id: string,
    userId: string,
  ): Promise<void> {
    await this.outletRow(businessId, id);
    await this.prisma.promotion.updateMany({
      where: { id, businessId, archivedAt: null },
      data: { archivedAt: new Date(), active: false, updatedBy: userId },
    });
    await this.audit.create(
      businessId,
      userId,
      'promotion.archived',
      'promotion',
      id,
      {},
    );
  }

  /** An outlet's own scheme; its brand's one is 403, anything else 404. */
  private async outletRow(businessId: string, id: string): Promise<Row> {
    const row = await this.prisma.promotion.findFirst({
      where: {
        id,
        archivedAt: null,
        OR: [
          { businessId },
          brandSchemeWhere(businessId, await this.currencyOf(businessId)),
        ],
      },
      select: ROW_SELECT,
    });
    if (!row) throw notFound();
    if (row.businessId !== businessId) {
      throw new ForbiddenException({
        code: 'PROMOTION_BRAND_OWNED',
        message: 'Your brand set this promotion. Ask head office to change it.',
      });
    }
    return row;
  }

  // ── Brand HQ ────────────────────────────────────────────────────────────

  async listForFranchise(
    franchiseId: string,
    userId: string,
  ): Promise<SchemeDto[]> {
    await this.franchises.validateFranchiseAccess(
      userId,
      franchiseId,
      FRANCHISE_ROLES.MEMBER,
    );
    const rows = await this.prisma.promotion.findMany({
      where: { franchiseId, archivedAt: null },
      select: ROW_SELECT,
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: 500,
    });
    // RX-22: names from the brand catalog only (HQ access checked above).
    const ids = targetIds(rows.map((r) => promotionRuleOf(r).target));
    const labels = await readTargetLabels(this.prisma, ids, () =>
      brandTargetLabelsSql(franchiseId, ids),
    );
    return rows.map((r) => PromotionService.view(r, true, labels));
  }

  /**
   * QA HQ-1: brand schemes apply only at outlets that have Promotions on
   * (`loadBusinessPromotions` reads `enabledFeatures`), so HQ is told which
   * of its stores have it off. Scoped like every HQ
   * read (`hqScope`: membership, area-manager outlets, active only).
   */
  async reachForFranchise(
    franchiseId: string,
    userId: string,
  ): Promise<BrandPromotionsReachDto> {
    const scope = await hqScope(this.prisma, franchiseId, userId, {
      activeOnly: true,
    });
    const stores = scope.outlets.filter((o) => o.kind !== 'warehouse');
    if (stores.length === 0) {
      return { brandStores: 0, promotionsOff: [] };
    }
    // Brand schemes reach only stores in the brand catalog's currency
    // (`brandSchemeWhere`, the catalog scope's rule): a store in another
    // currency, or any store of a brand with no catalog, gets none of them.
    const currencies = [...new Set(stores.map((o) => o.currency))];
    const priced = new Set<string>();
    for (const currency of currencies) {
      const brandIn = await this.prisma.franchise.count({
        where: { id: franchiseId, catalog: { is: { currency } } },
      });
      if (brandIn > 0) priced.add(currency);
    }
    const eligible = stores.filter((o) => priced.has(o.currency));
    if (eligible.length === 0) return { brandStores: 0, promotionsOff: [] };
    const rows = await TenantContext.runCrossTenant(() =>
      this.prisma.business.findMany({
        where: {
          id: { in: eligible.map((o) => o.businessId) },
          franchiseId,
        },
        select: { id: true, type: true, enabledFeatures: true },
      }),
    );
    const byId = new Map(rows.map((r) => [r.id, r]));
    const onBrand = eligible.flatMap((o) => {
      const row = byId.get(o.businessId);
      return row ? [{ outlet: o, row }] : [];
    });
    return {
      brandStores: onBrand.length,
      promotionsOff: onBrand
        .filter(({ row }) => !row.enabledFeatures.includes('promotions'))
        .map(({ outlet: o, row }) => ({
          businessId: o.businessId,
          name: o.name,
          type: row.type,
          slug: o.slug,
          canEnable:
            franchiseRoleAtOutlet(scope.role, {
              relation: o.relation,
              hqAccess: o.hqAccess,
            }) === USER_ROLES.FRANCHISE_OWNER,
        })),
    };
  }

  async createForFranchise(
    franchiseId: string,
    dto: CreateSchemeDto,
    userId: string,
  ): Promise<SchemeDto> {
    await this.hqWriter(franchiseId, userId);
    const row = await this.create({ franchiseId }, dto, userId);
    await this.hqAudit(franchiseId, userId, 'promotion.created', row.id, {
      kind: row.kind,
    });
    return PromotionService.view(row, true);
  }

  async updateForFranchise(
    franchiseId: string,
    id: string,
    dto: UpdateSchemeDto,
    userId: string,
  ): Promise<SchemeDto> {
    await this.hqWriter(franchiseId, userId);
    const current = await this.prisma.promotion.findFirst({
      where: { id, franchiseId, archivedAt: null },
      select: ROW_SELECT,
    });
    if (!current) throw notFound();
    const row = await this.update(current, dto, userId);
    await this.hqAudit(franchiseId, userId, 'promotion.updated', id, {
      fields: Object.keys(dto),
      version: row.version,
    });
    return PromotionService.view(row, true);
  }

  async archiveForFranchise(
    franchiseId: string,
    id: string,
    userId: string,
  ): Promise<void> {
    await this.hqWriter(franchiseId, userId);
    const res = await this.prisma.promotion.updateMany({
      where: { id, franchiseId, archivedAt: null },
      data: { archivedAt: new Date(), active: false, updatedBy: userId },
    });
    if (res.count === 0) throw notFound();
    await this.hqAudit(franchiseId, userId, 'promotion.archived', id, {});
  }

  /** HQ write access, then the RX-36 HQ coverage gate. */
  private async hqWriter(franchiseId: string, userId: string): Promise<void> {
    await this.franchises.validateFranchiseAccess(
      userId,
      franchiseId,
      FRANCHISE_ROLES.OWNER,
    );
    await this.franchises.assertHqWritable(franchiseId, userId);
  }

  private async hqAudit(
    franchiseId: string,
    userId: string,
    action: string,
    targetId: string,
    details: Record<string, unknown>,
  ): Promise<void> {
    await recordFranchiseAudit(this.prisma, {
      franchiseId,
      actorUserId: userId,
      action,
      targetType: 'brand_catalog',
      targetId,
      details: { ...details, promotion: true },
    }).catch((e: unknown) =>
      this.logger.error(
        `Franchise audit row ${action} for ${franchiseId} failed: ${(e as Error).message}`,
      ),
    );
  }

  // ── Shared ─────────────────────────────────────────────────────────────

  private async create(
    owner: Owner,
    dto: CreateSchemeDto,
    userId: string,
  ): Promise<Row> {
    const rule = PromotionService.ruleFrom(dto);
    PromotionService.assertValid(rule);
    // The pricing reads at most this many live schemes per owner.
    const live = await this.prisma.promotion.count({
      where: { ...owner, archivedAt: null },
    });
    if (live >= MAX_LIVE_SCHEMES) {
      throw new ConflictException({
        code: 'PROMOTION_LIMIT_REACHED',
        message: `There are already ${MAX_LIVE_SCHEMES} promotions. Remove old ones first.`,
        details: { limit: MAX_LIVE_SCHEMES },
      });
    }
    return this.prisma.promotion.create({
      data: {
        ...owner,
        ...PromotionService.columns(rule),
        active: dto.active ?? true,
        createdBy: userId,
        updatedBy: userId,
      },
      select: ROW_SELECT,
    });
  }

  private async update(
    current: Row,
    dto: UpdateSchemeDto,
    userId: string,
  ): Promise<Row> {
    const before = promotionRuleOf(current);
    const merged = PromotionService.ruleFrom({
      ...before,
      ...dto,
    } as unknown as CreateSchemeDto);
    PromotionService.assertValid(merged);
    // Scoped by the owner already read; `version` counts edits (devices
    // pick the change up with their next pricing kit).
    const res = await this.prisma.promotion.updateMany({
      where: {
        id: current.id,
        archivedAt: null,
        ...(current.businessId
          ? { businessId: current.businessId }
          : { franchiseId: current.franchiseId }),
      },
      data: {
        ...PromotionService.columns(merged),
        ...(dto.active !== undefined && { active: dto.active }),
        version: { increment: 1 },
        updatedBy: userId,
      },
    });
    if (res.count === 0) throw notFound();
    const row = await this.prisma.promotion.findFirst({
      where: { id: current.id },
      select: ROW_SELECT,
    });
    if (!row) throw notFound();
    return row;
  }

  /** A request (or a merged edit) as a scheduled rule. */
  static ruleFrom(dto: CreateSchemeDto): ScheduledPromotionRule {
    const target = targetOf(dto.target);
    const out: ScheduledPromotionRule = {
      id: 'new',
      name: (dto.name ?? '').trim(),
      kind: dto.kind,
      ...(target && { target }),
      ...(dto.kind === 'bill_tier' && dto.tiers && { tiers: dto.tiers }),
      ...(dto.stackable === true && { stackable: true }),
      ...(dto.priority && { priority: dto.priority }),
      startsOn: dto.startsOn ?? null,
      endsOn: dto.endsOn ?? null,
      ...(dto.days?.length && { days: [...new Set(dto.days)].sort() }),
      fromTime: dto.fromTime ?? null,
      toTime: dto.toTime ?? null,
    };
    for (const k of FIGURES) {
      if (typeof dto[k] === 'number') out[k] = dto[k];
    }
    return out;
  }

  static assertValid(rule: ScheduledPromotionRule): void {
    const problem = promotionRuleProblem(rule);
    if (problem) {
      throw new BadRequestException({
        code: 'PROMOTION_INVALID',
        message: `Check the promotion's ${problem.field}.`,
        details: problem,
      });
    }
  }

  /** The row columns of a rule (the figures a kind doesn't use are dropped). */
  static columns(rule: ScheduledPromotionRule) {
    const figures: Record<string, number> = {};
    const used: Record<string, readonly (typeof FIGURES)[number][]> = {
      percent_off: ['value'],
      amount_off: ['value'],
      buy_x_get_y: ['buyQty', 'getQty', 'getPercent'],
      n_for_price: ['bundleQty', 'bundlePrice'],
      bill_tier: [],
    };
    for (const k of used[rule.kind] ?? []) {
      const v = rule[k];
      if (typeof v === 'number') figures[k] = v;
    }
    const json = {
      ...figures,
      ...(rule.target && { target: rule.target }),
      ...(rule.kind === 'bill_tier' && rule.tiers && { tiers: rule.tiers }),
    };
    return {
      name: rule.name,
      kind: rule.kind,
      rule: json as unknown as Prisma.InputJsonValue,
      stackable: rule.stackable === true,
      priority: Number(rule.priority) || 0,
      startsOn: rule.startsOn
        ? new Date(`${rule.startsOn}T00:00:00.000Z`)
        : null,
      endsOn: rule.endsOn ? new Date(`${rule.endsOn}T00:00:00.000Z`) : null,
      days: rule.days ? [...rule.days] : [],
      fromTime: rule.fromTime ?? null,
      toTime: rule.toTime ?? null,
    };
  }

  static view(row: Row, editable: boolean, labels?: TargetLabelMap): SchemeDto {
    const rule = promotionRuleOf(row);
    return {
      ...rule,
      scope: row.businessId ? 'outlet' : 'brand',
      editable,
      active: row.active,
      version: row.version,
      updatedAt: row.updatedAt.toISOString(),
      ...(labels &&
        rule.target && { targetLabels: labelsFor(rule.target, labels) }),
    };
  }
}
