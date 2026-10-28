import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, type SubscriptionPlan } from '@prisma/client';
import { LIVE_STATUSES } from 'src/lib/billing';
import type { CreatePlanDto } from './dto/create-plan.dto';
import type { UpdatePlanDto } from './dto/update-plan.dto';
import {
  FROZEN_PLAN_FIELDS,
  PLAN_COUNT_INCLUDE,
  assertNotFrozen,
  assertProductMatches,
  assertYearlyPrice,
  changedPlanFields,
  changesPrice,
  definedKeys,
  isProtectedPlan,
  needsProductCheck,
  newPlanData,
  nextMonthlyPrice,
  nextProductId,
  nextYearlyPrice,
  planCreateAudit,
  planCurrency,
  planUpdateAudit,
  planUpdateData,
  planVersionAudit,
  planVersionData,
  protectedPlanMessage,
  renamed,
  versionKeepsYearly,
  versionNaming,
  type DodoProductInfo,
  type ExpectedProduct,
  type PlanVersionInput,
} from './admin-plan-rules';
import {
  adminAudit,
  type AdminContext,
  type AdminDeps,
  type PlanId,
  type DodoProductId,
} from './admin-shared';

function planNotFound(id: PlanId) {
  return new NotFoundException(`Plan with ID ${id} not found`);
}

/** Subscription plans: list, detail, create, edit, archive and versions. */
export class AdminPlansService {
  constructor(private readonly deps: AdminDeps) {}

  private get prisma() {
    return this.deps.prisma;
  }

  async getAllPlans(): Promise<any[]> {
    const plans = await this.prisma.subscriptionPlan.findMany({
      orderBy: [{ sortOrder: 'asc' }, { version: 'asc' }],
      include: PLAN_COUNT_INCLUDE,
    });
    const [live, scheduled] = await Promise.all([
      this.prisma.subscription.groupBy({
        by: ['planId'],
        where: { status: { in: [...LIVE_STATUSES] } },
        _count: { _all: true },
      }),
      this.prisma.subscription.groupBy({
        by: ['pendingPlanId'],
        where: {
          status: { in: [...LIVE_STATUSES] },
          pendingPlanId: { not: null },
        },
        _count: { _all: true },
      }),
    ]);
    const liveOf = new Map(live.map((r) => [r.planId, r._count._all]));
    const schedOf = new Map(
      scheduled.map((r) => [r.pendingPlanId, r._count._all]),
    );
    return plans.map((p) => {
      const liveSubscribers = liveOf.get(p.id) ?? 0;
      const scheduledSubscribers = schedOf.get(p.id) ?? 0;
      return {
        ...p,
        liveSubscribers,
        scheduledSubscribers,
        // D22: price, product and limits frozen while anyone is on it.
        frozen: liveSubscribers + scheduledSubscribers > 0,
      };
    });
  }

  /**
   * Live = trialing, active, past due or on hold (BE-PA-39: the old
   * "active only" count missed trials and mislabelled the total).
   */
  private planCounts(id: PlanId) {
    return Promise.all([
      this.prisma.subscription.count({
        where: { planId: id, status: { in: [...LIVE_STATUSES] } },
      }),
      this.prisma.subscription.count({
        where: { planId: id, status: 'trialing' },
      }),
      this.prisma.subscription.count({
        where: { pendingPlanId: id, status: { in: [...LIVE_STATUSES] } },
      }),
      this.prisma.subscription.count({ where: { planId: id } }),
    ]);
  }

  /** The version a plan replaced, and the newest one that replaced it. */
  private planLineage(plan: SubscriptionPlan) {
    const select = { id: true, slug: true, displayName: true, version: true };
    return Promise.all([
      plan.supersedesPlanId
        ? this.prisma.subscriptionPlan.findUnique({
            where: { id: plan.supersedesPlanId },
            select,
          })
        : Promise.resolve(null),
      this.prisma.subscriptionPlan.findFirst({
        where: { supersedesPlanId: plan.id },
        orderBy: { version: 'desc' },
        select,
      }),
    ]);
  }

  async getPlanDetail(id: PlanId): Promise<any> {
    const plan = await this.prisma.subscriptionPlan.findUnique({
      where: { id },
      include: PLAN_COUNT_INCLUDE,
    });

    if (!plan) {
      throw planNotFound(id);
    }

    const [
      liveSubscribers,
      trialingSubscribers,
      scheduledSubscribers,
      totalSubscribers,
    ] = await this.planCounts(id);

    const [supersedes, supersededBy] = await this.planLineage(plan);
    return {
      ...plan,
      activeSubscribers: liveSubscribers,
      liveSubscribers,
      trialingSubscribers,
      scheduledSubscribers,
      totalSubscribers,
      frozen: liveSubscribers + scheduledSubscribers > 0,
      frozenFields: [...FROZEN_PLAN_FIELDS],
      supersedes,
      supersededBy,
    };
  }

  /** A plan name or slug nobody else has (they are unique columns). */
  private async assertPlanFree(field: 'name' | 'slug', value: string) {
    const existing = await this.prisma.subscriptionPlan.findUnique({
      where: (field === 'name'
        ? { name: value }
        : { slug: value }) as Prisma.SubscriptionPlanWhereUniqueInput,
    });
    if (existing) {
      throw new BadRequestException(
        `A plan with ${field} "${value}" already exists`,
      );
    }
  }

  async createPlan(dto: CreatePlanDto, ctx: AdminContext): Promise<any> {
    await this.assertPlanFree('name', dto.name);
    await this.assertPlanFree('slug', dto.slug);

    assertYearlyPrice(dto.priceMonthly, dto.priceYearly);
    if (dto.dodoProductId) {
      await this.validateDodoProduct(dto.dodoProductId, {
        priceMonthly: dto.priceMonthly,
        currency: planCurrency(dto),
      });
    }

    const plan = await this.prisma.$transaction(async (tx) => {
      const created = await tx.subscriptionPlan.create({
        data: newPlanData(dto),
        include: PLAN_COUNT_INCLUDE,
      });
      await adminAudit(tx, ctx, {
        action: 'admin.plan.create',
        targetType: 'plan',
        targetId: created.id,
        after: planCreateAudit(created),
      });
      return created;
    });

    this.deps.logger.log(`Plan "${plan.name}" (${plan.id}) created`);

    return plan;
  }

  /**
   * D22: with live or scheduled subscribers, slug, price, currency,
   * product and limits are frozen; a change is a new version. A price
   * change must keep the yearly price in bounds. Local checks only.
   */
  private async assertPlanEditAllowed(
    id: PlanId,
    existing: SubscriptionPlan,
    dto: UpdatePlanDto,
  ) {
    const subscribers = await this.planSubscriberCount(id);
    const changed = this.changedFields(existing, dto);
    assertNotFrozen(changed, subscribers);
    if (changesPrice(changed)) {
      assertYearlyPrice(
        nextMonthlyPrice(dto, existing),
        nextYearlyPrice(dto, existing),
      );
    }
  }

  private changedFields(existing: SubscriptionPlan, dto: UpdatePlanDto) {
    return changedPlanFields(
      existing as unknown as Record<string, unknown>,
      dto as unknown as Record<string, unknown>,
    );
  }

  /**
   * A price or product change is checked at Dodo (the product exists, is
   * free and matches). Called last (CH-4c): nothing local can still refuse
   * the edit once Dodo has been asked.
   */
  private async assertProductStillMatches(
    id: PlanId,
    existing: SubscriptionPlan,
    dto: UpdatePlanDto,
  ) {
    const nextProduct = nextProductId(dto, existing);
    if (!nextProduct || !needsProductCheck(this.changedFields(existing, dto))) {
      return;
    }
    await this.validateDodoProduct(
      nextProduct,
      {
        priceMonthly: nextMonthlyPrice(dto, existing),
        currency: dto.currency ?? existing.currency,
      },
      id,
    );
  }

  /** A changed name or slug must be free. */
  private async assertRenameFree(
    dto: UpdatePlanDto,
    existing: SubscriptionPlan,
  ) {
    if (renamed(dto.name, existing.name)) {
      await this.assertPlanFree('name', dto.name);
    }
    if (renamed(dto.slug, existing.slug)) {
      await this.assertPlanFree('slug', dto.slug);
    }
  }

  async updatePlan(
    id: PlanId,
    dto: UpdatePlanDto,
    ctx: AdminContext,
  ): Promise<any> {
    const existing = await this.prisma.subscriptionPlan.findUnique({
      where: { id },
      include: PLAN_COUNT_INCLUDE,
    });

    if (!existing) {
      throw planNotFound(id);
    }

    // CH-4c: every local check (freeze, yearly bound, name/slug free)
    // before the Dodo product lookup, which is the slow, remote one.
    await this.assertPlanEditAllowed(id, existing, dto);
    await this.assertRenameFree(dto, existing);
    await this.assertProductStillMatches(id, existing, dto);

    const plan = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.subscriptionPlan.update({
        where: { id },
        data: planUpdateData(dto),
        include: PLAN_COUNT_INCLUDE,
      });
      // Versioning and price freezes are phase B (D22); record what moved.
      await adminAudit(tx, ctx, {
        action: 'admin.plan.update',
        targetType: 'plan',
        targetId: id,
        before: planUpdateAudit(existing),
        after: {
          updatedFields: definedKeys(dto),
          ...planUpdateAudit(updated),
        },
      });
      return updated;
    });

    this.deps.logger.log(`Plan "${plan.name}" (${plan.id}) updated`);

    return plan;
  }

  /**
   * Archive (or restore) a plan. Archiving a plan with live or scheduled
   * subscribers is allowed and keeps serving them (CH-4c, PRD 18 ADM-FR-24
   * and §9 case 8): their subscriptions, renewals and scheduled changes stay
   * on it; only new purchases and the admin change-plan picker refuse an
   * archived plan (`PLAN_NOT_PURCHASABLE`). The counts are recorded on the
   * audit row and returned, so the console's confirmation can say how many
   * are affected.
   */
  async archivePlan(id: PlanId, ctx: AdminContext): Promise<any> {
    const plan = await this.prisma.subscriptionPlan.findUnique({
      where: { id },
    });

    if (!plan) {
      throw planNotFound(id);
    }

    const newStatus = plan.status === 'active' ? 'archived' : 'active';
    if (newStatus === 'archived' && isProtectedPlan(plan.slug)) {
      throw new ConflictException({
        code: 'PLAN_PROTECTED',
        message: protectedPlanMessage(plan.slug),
      });
    }

    const [liveSubscribers, scheduledSubscribers] =
      await this.planSubscriberCounts(id);
    const updated = await this.prisma.$transaction(async (tx) => {
      const row = await tx.subscriptionPlan.update({
        where: { id },
        data: { status: newStatus },
        include: PLAN_COUNT_INCLUDE,
      });
      await adminAudit(tx, ctx, {
        action: 'admin.plan.archive_toggle',
        targetType: 'plan',
        targetId: id,
        before: { status: plan.status },
        after: { status: newStatus, liveSubscribers, scheduledSubscribers },
      });
      return row;
    });

    this.deps.logger.log(
      `Plan "${updated.name}" (${updated.id}) status changed to ${newStatus}`,
    );

    return { ...updated, liveSubscribers, scheduledSubscribers };
  }

  /** [live (trialing/active/past due/on hold), scheduled] subscribers. */
  private planSubscriberCounts(planId: PlanId): Promise<[number, number]> {
    return Promise.all([
      this.prisma.subscription.count({
        where: { planId, status: { in: [...LIVE_STATUSES] } },
      }),
      this.prisma.subscription.count({
        where: { pendingPlanId: planId, status: { in: [...LIVE_STATUSES] } },
      }),
    ]);
  }

  /** Live or scheduled subscribers, together. */
  private async planSubscriberCount(planId: PlanId): Promise<number> {
    const [live, scheduled] = await this.planSubscriberCounts(planId);
    return live + scheduled;
  }

  /** `PLAN_PRODUCT_INVALID` when another plan already uses the product. */
  private async assertProductUnused(
    productId: DodoProductId,
    exceptPlanId?: PlanId,
  ) {
    const taken = await this.prisma.subscriptionPlan.findFirst({
      where: {
        dodoProductId: productId,
        ...(exceptPlanId ? { id: { not: exceptPlanId } } : {}),
      },
      select: { slug: true },
    });
    if (taken) {
      throw new BadRequestException({
        code: 'PLAN_PRODUCT_INVALID',
        message: `That Dodo product is already used by the plan '${taken.slug}'.`,
        details: { field: 'dodoProductId' },
      });
    }
  }

  /** The product as Dodo describes it; unreachable or unknown is refused. */
  private async describeDodoProduct(
    productId: DodoProductId,
  ): Promise<DodoProductInfo> {
    let info: DodoProductInfo | null;
    try {
      info = await this.deps.gateway.describeProduct(productId);
    } catch {
      throw new BadGatewayException({
        code: 'BILLING_PROVIDER_ERROR',
        message:
          "Dodo couldn't be reached to check the product. Nothing was saved.",
      });
    }
    if (!info) {
      throw new BadRequestException({
        code: 'PLAN_PRODUCT_INVALID',
        message:
          "Dodo has no product with that id. Check it in Dodo's dashboard.",
        details: { field: 'dodoProductId' },
      });
    }
    return info;
  }

  /**
   * A Dodo product id must exist at Dodo and not belong to another plan
   * (`PLAN_PRODUCT_INVALID`). Provider errors propagate as
   * `BILLING_PROVIDER_ERROR`: nothing is saved.
   */
  private async validateDodoProduct(
    productId: DodoProductId,
    expected: ExpectedProduct,
    exceptPlanId?: PlanId,
  ): Promise<void> {
    await this.assertProductUnused(productId, exceptPlanId);
    const info = await this.describeDodoProduct(productId);
    assertProductMatches(info, expected);
  }

  /** The next version number across every version of the plan's base. */
  private async nextVersion(current: SubscriptionPlan): Promise<number> {
    const { baseSlug } = versionNaming(current);
    const latest = await this.prisma.subscriptionPlan.findFirst({
      where: {
        OR: [{ slug: baseSlug }, { slug: { startsWith: `${baseSlug}-v` } }],
      },
      orderBy: { version: 'desc' },
      select: { version: true },
    });
    return Math.max(latest?.version ?? 1, current.version) + 1;
  }

  /**
   * A new version of a plan with subscribers (D22): a new row with a new
   * slug (`<base>-v<n>`), its own Dodo product, the changed price/limits,
   * `supersedesPlanId` set. It takes over the public listing (the old
   * version turns private) while existing subscribers stay on the old
   * version until an admin moves them with change-plan. Step-up is checked
   * by the controller.
   */
  async createPlanVersion(
    id: PlanId,
    dto: PlanVersionInput,
    ctx: AdminContext,
  ) {
    const current = await this.prisma.subscriptionPlan.findUnique({
      where: { id },
    });
    if (!current) throw planNotFound(id);
    if (current.slug === 'free') {
      throw new ConflictException({
        code: 'PLAN_PROTECTED',
        message: 'The Free plan has no versions.',
      });
    }
    const nextMonthly = dto.priceMonthly ?? Number(current.priceMonthly);
    const keepYearly = versionKeepsYearly(current, nextMonthly);
    await this.validateDodoProduct(dto.dodoProductId, {
      priceMonthly: nextMonthly,
      currency: current.currency,
    });

    const version = await this.nextVersion(current);

    const created = await this.prisma.$transaction(async (tx) => {
      const plan = await tx.subscriptionPlan.create({
        data: planVersionData(current, dto, version, keepYearly),
      });
      if (current.isPublic) {
        await tx.subscriptionPlan.update({
          where: { id: current.id },
          data: { isPublic: false },
        });
      }
      await adminAudit(tx, ctx, {
        action: 'admin.plan.version_create',
        targetType: 'plan',
        targetId: plan.id,
        reason: dto.reason,
        ...planVersionAudit(current, plan, version),
      });
      return plan;
    });
    this.deps.logger.log(
      `Plan ${current.slug} → new version ${created.slug} by ${ctx.adminId}`,
    );
    return this.getPlanDetail(created.id);
  }
}
