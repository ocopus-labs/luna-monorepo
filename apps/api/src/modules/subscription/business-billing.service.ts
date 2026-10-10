import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma, Subscription, SubscriptionPlan } from '@prisma/client';
import { INDIAN_STATES, findIndianState } from '@ocopus/domain';
import { PrismaService } from '../prisma/prisma.service';
import {
  billingConfig,
  LIVE_STATUSES,
  limitForApi,
  loadEntitlementRow,
  monthlyPaise,
  openBillingField,
  sealBillingField,
  resolveEntitlement,
  type Entitlement,
  type PlanRef,
} from 'src/lib/billing';
import { primaryFrontendUrl } from 'src/lib/common/utils';
import { validateRegistrationNumber } from 'src/modules/tax';
import { BILLING_GATEWAY, type BillingGateway } from './billing-gateway';
import { PlanService } from './plan.service';
import {
  SubscriptionService,
  carryBillingDetails,
} from './subscription.service';
import type {
  AccountBillingResponseDto,
  BillingDetailsDto,
  BillingInvoicesResponseDto,
  BillingPlanRefDto,
  BusinessBillingStateDto,
  ChangePlanResultDto,
  UpdateBillingDetailsDto,
} from './dto/business-billing.dto';

type Tx = Prisma.TransactionClient;

/** A checkout started this recently blocks a second one (double billing). */
const CHECKOUT_HOLD_MS = 30 * 60 * 1000;
const INVOICE_PAGE = 20;

export interface BillingActor {
  id: string;
  email: string;
  name?: string | null;
}

interface PendingCheckout {
  planSlug: string;
  at: string;
  url: string | null;
}

export function planRefDto(plan: PlanRef): BillingPlanRefDto {
  return {
    id: plan.id,
    slug: plan.slug,
    displayName: plan.displayName,
    maxTeamMembers: limitForApi(plan.maxTeamMembers),
    maxOrdersPerMonth: limitForApi(plan.maxOrdersPerMonth),
  };
}

function metaOf(
  row: Pick<Subscription, 'metadata'> | null,
): Record<string, unknown> {
  return row?.metadata &&
    typeof row.metadata === 'object' &&
    !Array.isArray(row.metadata)
    ? (row.metadata as Record<string, unknown>)
    : {};
}

/** State name for Dodo's billing address from a GST state code. */
function stateName(code: string | null | undefined): string | null {
  if (!code) return null;
  return INDIAN_STATES.find((s) => s.gstCode === code)?.name ?? null;
}

/**
 * The owner's billing for one business (platform-admin brief §3, §4, §12.1).
 *
 * Rules every method keeps:
 * - Dodo first, then us: a local change that Dodo bills is written only after
 *   Dodo answered 200 (cancel, resume, scheduled downgrade); plan upgrades
 *   and activations change locally only on the webhook.
 * - Checkout only from Free, trial or comp; a business with a live Dodo
 *   subscription gets `ALREADY_SUBSCRIBED`, and a checkout started in the
 *   last 30 min blocks a second (`CHECKOUT_IN_PROGRESS`), so an owner can't
 *   end up paying twice (BE-PA-09). Change-plan never returns a checkout.
 * - Every business-scoped query is filtered by the business id the guard
 *   verified.
 */
@Injectable()
export class BusinessBillingService {
  private readonly logger = new Logger(BusinessBillingService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly plans: PlanService,
    private readonly lifecycle: SubscriptionService,
    @Inject(BILLING_GATEWAY) private readonly gateway: BillingGateway,
  ) {}

  private async gatewayCall<T>(what: string, fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      // Status/name only: provider messages can echo the GSTIN or email.
      const status = (err as { status?: number })?.status;
      this.logger.error(
        `Billing provider ${what} failed: ${status ?? (err instanceof Error ? err.name : 'error')}`,
      );
      throw new BadGatewayException({
        code: 'BILLING_PROVIDER_ERROR',
        message:
          "The payment provider didn't accept that. Nothing has changed; try again in a minute.",
      });
    }
  }

  private async audit(
    tx: Pick<Tx, 'auditLog'>,
    businessId: string,
    userId: string,
    action: string,
    details: Record<string, string | number | boolean | null>,
  ) {
    await tx.auditLog.create({
      data: {
        restaurantId: businessId,
        userId,
        action,
        resource: 'subscription',
        resourceId: null,
        details,
      },
    });
  }

  /**
   * The row that holds the business's billing now: its live row, else a
   * cancelled Dodo row still inside its paid period, else (a business with
   * no row at all) a new Free row. A kept paid period must never get a Free
   * row early: that would drop the business to Free mid-period.
   */
  private async liveRow(tx: Tx, businessId: string): Promise<Subscription> {
    const current = await loadEntitlementRow(tx, businessId, new Date());
    if (current) return current;
    const business = await tx.restaurant.findUnique({
      where: { id: businessId },
      select: { ownerId: true },
    });
    if (!business) throw new NotFoundException('Business not found');
    return this.lifecycle.createFreeRow(tx, businessId, business.ownerId, null);
  }

  private async lockBusiness(tx: Tx, businessId: string) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`billing:${businessId}`}))`;
  }

  // ── Reads ──────────────────────────────────────────────────────────────

  async getSubscription(
    businessId: string,
    viewer: { canManage: boolean },
    now = new Date(),
  ): Promise<BusinessBillingStateDto> {
    const [entitlement, row, business] = await Promise.all([
      resolveEntitlement(this.prisma, businessId, now),
      loadEntitlementRow(this.prisma, businessId, now),
      this.prisma.restaurant.findUnique({
        where: { id: businessId },
        select: {
          featureGraceExpiresAt: true,
          owner: { select: { name: true } },
        },
      }),
    ]);
    if (!business) throw new NotFoundException('Business not found');
    return this.toDto(entitlement, row, business, viewer.canManage, now);
  }

  private toDto(
    e: Entitlement,
    row: Subscription | null,
    business: {
      featureGraceExpiresAt: Date | null;
      owner: { name: string | null } | null;
    },
    canManage: boolean,
    now: Date,
  ): BusinessBillingStateDto {
    const meta = metaOf(row);
    const reason = meta.trialIneligibleReason;
    return {
      businessId: e.restaurantId,
      subscriptionId: e.subscriptionId,
      plan: planRefDto(e.plan),
      billedPlan: planRefDto(e.rowPlan),
      tier: e.tier,
      entitled: e.entitled,
      status: e.status,
      source: e.source,
      currentPeriodStart: e.periodStart,
      currentPeriodEnd: e.periodEnd,
      cancelAtPeriodEnd: e.cancelAtPeriodEnd,
      pendingPlan: e.pendingPlan ? planRefDto(e.pendingPlan) : null,
      pendingPlanEffectiveAt: e.pendingPlanEffectiveAt,
      trialEndsAt: e.trialEndsAt,
      compUntil: e.compUntil,
      pastDueEndsAt: e.pastDueEndsAt,
      graceExpiresAt:
        business.featureGraceExpiresAt && business.featureGraceExpiresAt > now
          ? business.featureGraceExpiresAt
          : null,
      recurringAmountPaise:
        row && row.source === 'dodo' && row.recurringAmountPaise
          ? monthlyPaise(row.recurringAmountPaise, row.billingInterval)
          : null,
      currency: row?.currency ?? 'INR',
      hasBillingAccount: !!e.dodoCustomerId,
      hasPaidSubscription: e.hasDodoSubscription,
      canManage,
      ownerName: business.owner?.name ?? null,
      trialIneligibleReason:
        reason === 'trial_used' ||
        reason === 'gstin_used' ||
        reason === 'unverified_new_account'
          ? reason
          : null,
      ownInvoicesRequired: !billingConfig().merchantOfRecord,
    };
  }

  async listInvoices(
    businessId: string,
    cursor?: string,
  ): Promise<BillingInvoicesResponseDto> {
    const rows = await this.prisma.subscriptionPayment.findMany({
      where: { restaurantId: businessId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: INVOICE_PAGE + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    const page = rows.slice(0, INVOICE_PAGE);
    return {
      invoices: page.map((p) => ({
        id: p.id,
        status: p.status === 'succeeded' ? 'succeeded' : 'failed',
        paidAt: p.paidAt,
        createdAt: p.createdAt,
        amountPaise: p.amountPaise,
        taxPaise: p.taxPaise,
        refundedPaise: p.refundedPaise,
        currency: p.currency,
        invoiceUrl: p.invoiceUrl,
      })),
      nextCursor: rows.length > INVOICE_PAGE ? page[page.length - 1].id : null,
    };
  }

  async getBillingDetails(businessId: string): Promise<BillingDetailsDto> {
    const [row, business] = await Promise.all([
      this.prisma.subscription.findFirst({
        where: { restaurantId: businessId, status: { in: [...LIVE_STATUSES] } },
        select: carryBillingSelect,
      }),
      this.prisma.restaurant.findUnique({
        where: { id: businessId },
        select: { name: true, settings: true, address: true },
      }),
    ]);
    if (!business) throw new NotFoundException('Business not found');
    const saved =
      row &&
      (row.taxId ||
        row.billingLegalName ||
        row.billingStateCode ||
        row.billingPincode);
    if (saved) {
      return {
        legalName: openBillingField(row.billingLegalName),
        gstin: openBillingField(row.taxId),
        stateCode: row.billingStateCode,
        pincode: row.billingPincode,
        prefilled: false,
      };
    }
    // Prefill from the business's tax settings and address (§3.7).
    const settings = (business.settings ?? {}) as Record<string, unknown>;
    const tax = (settings.tax ?? {}) as Record<string, unknown>;
    const address = (business.address ?? {}) as Record<string, unknown>;
    const gstin =
      typeof tax.registrationNumber === 'string' && tax.registrationNumber
        ? tax.registrationNumber.toUpperCase()
        : null;
    const state =
      typeof address.state === 'string'
        ? findIndianState(address.state)
        : undefined;
    const pincode =
      typeof address.postalCode === 'string' &&
      /^[1-9]\d{5}$/.test(address.postalCode)
        ? address.postalCode
        : null;
    return {
      legalName: business.name,
      gstin,
      stateCode: state?.gstCode ?? (gstin ? gstin.slice(0, 2) : null),
      pincode,
      prefilled: true,
    };
  }

  async updateBillingDetails(
    businessId: string,
    actor: BillingActor,
    dto: UpdateBillingDetailsDto,
  ): Promise<BillingDetailsDto> {
    const gstin = dto.gstin
      ? dto.gstin.replace(/\s+/g, '').toUpperCase()
      : null;
    if (gstin) {
      const check = validateRegistrationNumber('gst_india', gstin);
      if (!check.valid) {
        throw new BadRequestException({
          code: 'BILLING_DETAILS_INVALID',
          message: check.error || 'That GSTIN is not valid.',
          details: { field: 'gstin' },
        });
      }
    }
    const stateCode = dto.stateCode ?? (gstin ? gstin.slice(0, 2) : null);
    if (stateCode && !stateName(stateCode)) {
      throw new BadRequestException({
        code: 'BILLING_DETAILS_INVALID',
        message: 'Choose the state the business is registered in.',
        details: { field: 'stateCode' },
      });
    }
    if (gstin && stateCode && gstin.slice(0, 2) !== stateCode) {
      throw new BadRequestException({
        code: 'BILLING_DETAILS_INVALID',
        message: "The GSTIN's state doesn't match the billing state.",
        details: { field: 'stateCode' },
      });
    }
    const details = {
      taxId: gstin,
      billingLegalName: dto.legalName?.trim() || null,
      billingStateCode: stateCode,
      billingPincode: dto.pincode ?? null,
    };

    const row = await this.prisma.$transaction((tx) =>
      this.liveRow(tx, businessId),
    );
    if (row.dodoSubscriptionId) {
      this.assertPayer(row, actor);
      await this.gatewayCall('billing details update', () =>
        this.gateway.updateBillingDetails(row.dodoSubscriptionId!, {
          legalName: details.billingLegalName,
          taxId: details.taxId,
          state: stateName(details.billingStateCode),
          pincode: details.billingPincode,
        }),
      );
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.subscription.update({
        where: { id: row.id },
        data: {
          ...details,
          taxId: sealBillingField(details.taxId),
          billingLegalName: sealBillingField(details.billingLegalName),
        },
      });
      await this.audit(tx, businessId, actor.id, 'billing.details_updated', {
        hasGstin: !!gstin,
        stateCode,
      });
    });
    // Farming defence: a GSTIN that already had a trial ends this one.
    if (gstin) {
      const owner = await this.prisma.restaurant.findUnique({
        where: { id: businessId },
        select: { ownerId: true },
      });
      if (owner)
        await this.lifecycle.bindTrialGstin(businessId, owner.ownerId, gstin);
    }
    return {
      legalName: details.billingLegalName,
      gstin: details.taxId,
      stateCode: details.billingStateCode,
      pincode: details.billingPincode,
      prefilled: false,
    };
  }

  // ── Checkout (§4 step 3) ───────────────────────────────────────────────

  async checkout(
    businessId: string,
    actor: BillingActor,
    planSlug: string,
    now = new Date(),
  ): Promise<{ checkoutUrl: string }> {
    const plan = await this.plans.getPurchasablePlan(planSlug);

    // Step 1, under the business lock: refuse a paying business, reuse or
    // refuse a checkout already in flight, and mark ours.
    const claim = await this.prisma.$transaction(async (tx) => {
      await this.lockBusiness(tx, businessId);
      const row = await this.liveRow(tx, businessId);
      if (row.dodoSubscriptionId) {
        throw new ConflictException({
          code: 'ALREADY_SUBSCRIBED',
          message:
            row.status === 'canceled'
              ? 'The current plan runs until the end of its paid period. Choose a plan after that.'
              : 'This business already has a paid plan. Change the plan instead of starting a new checkout.',
        });
      }
      const meta = metaOf(row);
      const pending = meta.pendingCheckout as PendingCheckout | undefined;
      if (
        pending &&
        now.getTime() - Date.parse(pending.at) < CHECKOUT_HOLD_MS
      ) {
        if (pending.planSlug === planSlug && pending.url) {
          return { reuse: pending.url, row };
        }
        throw new ConflictException({
          code: 'CHECKOUT_IN_PROGRESS',
          message:
            'A checkout for this business is already open. Finish it, or try again in 30 minutes.',
        });
      }
      const next: PendingCheckout = {
        planSlug,
        at: now.toISOString(),
        url: null,
      };
      await tx.subscription.update({
        where: { id: row.id },
        data: {
          metadata: {
            ...meta,
            pendingCheckout: { ...next },
          } as Prisma.InputJsonValue,
        },
      });
      return { reuse: null, row };
    });
    if (claim.reuse) return { checkoutUrl: claim.reuse };
    const row = claim.row;

    const payerCustomer = await this.prisma.subscription.findFirst({
      where: { billingUserId: actor.id, dodoCustomerId: { not: null } },
      orderBy: { createdAt: 'desc' },
      select: { dodoCustomerId: true },
    });
    const returnUrl = new URL(
      '/dashboard/subscriptions/result',
      primaryFrontendUrl(),
    );
    returnUrl.searchParams.set('business', businessId);
    returnUrl.searchParams.set('plan', plan.slug);
    returnUrl.searchParams.set('from', 'checkout');

    let checkout: { checkoutUrl: string };
    try {
      checkout = await this.gatewayCall('checkout', () =>
        this.gateway.createSubscriptionCheckout({
          productId: plan.dodoProductId!,
          customer: {
            customerId: payerCustomer?.dodoCustomerId ?? null,
            email: actor.email,
            name: actor.name || actor.email.split('@')[0],
          },
          returnUrl: returnUrl.toString(),
          metadata: {
            restaurant_id: businessId,
            billing_user_id: actor.id,
            plan_slug: plan.slug,
            env: process.env.NODE_ENV ?? 'development',
          },
          billing: {
            legalName: openBillingField(row.billingLegalName),
            taxId: openBillingField(row.taxId),
            state: stateName(row.billingStateCode),
            pincode: row.billingPincode,
          },
        }),
      );
    } catch (err) {
      await this.setPendingCheckout(row.id, null);
      throw err;
    }
    await this.setPendingCheckout(row.id, {
      planSlug: plan.slug,
      at: now.toISOString(),
      url: checkout.checkoutUrl,
    });
    await this.audit(
      this.prisma,
      businessId,
      actor.id,
      'billing.checkout_started',
      {
        planSlug: plan.slug,
      },
    );
    return { checkoutUrl: checkout.checkoutUrl };
  }

  private async setPendingCheckout(
    rowId: string,
    pending: PendingCheckout | null,
  ) {
    const row = await this.prisma.subscription.findUnique({
      where: { id: rowId },
      select: { metadata: true },
    });
    if (!row) return;
    const meta = { ...metaOf(row) };
    if (pending) meta.pendingCheckout = { ...pending };
    else delete meta.pendingCheckout;
    await this.prisma.subscription.update({
      where: { id: rowId },
      data: { metadata: meta as Prisma.InputJsonValue },
    });
  }

  // ── Plan changes (§4 steps 11–12) ──────────────────────────────────────

  private async paidRow(
    businessId: string,
  ): Promise<Subscription & { plan: SubscriptionPlan }> {
    const row = await this.prisma.subscription.findFirst({
      where: { restaurantId: businessId, status: { in: [...LIVE_STATUSES] } },
      include: { plan: true },
    });
    if (!row?.dodoSubscriptionId) {
      throw new ConflictException({
        code: 'NO_PAID_SUBSCRIPTION',
        message:
          'This business has no paid plan to change. Choose a plan to start one.',
      });
    }
    return row;
  }

  /**
   * Dodo bills the payer's card: only the payer may change, cancel or resume
   * it (a new owner after a transfer, or a franchise owner, is not the payer;
   * the transfer already scheduled the old payer's cancel, §3.6).
   */
  private assertPayer(
    row: Pick<Subscription, 'billingUserId'>,
    actor: BillingActor,
  ) {
    if (row.billingUserId !== actor.id) {
      throw new ForbiddenException({
        code: 'NOT_BILLING_PAYER',
        message:
          'This plan is paid by another account. Only that account can change it; start your own plan when it ends.',
      });
    }
  }

  async changePlan(
    businessId: string,
    actor: BillingActor,
    planSlug: string,
    now = new Date(),
  ): Promise<ChangePlanResultDto> {
    if (planSlug === 'free') {
      throw new BadRequestException({
        code: 'PLAN_NOT_PURCHASABLE',
        message:
          'To move to Free, cancel the plan; it stays until the end of the period.',
      });
    }
    const target = await this.plans.getPurchasablePlan(planSlug);
    const row = await this.paidRow(businessId);
    this.assertPayer(row, actor);
    if (row.status === 'past_due' || row.status === 'on_hold') {
      throw new ConflictException({
        code: 'PAYMENT_PAST_DUE',
        message:
          'Update the payment method first; plan changes are paused until the payment goes through.',
      });
    }
    if (row.cancelAtPeriodEnd) {
      throw new ConflictException({
        code: 'CANCEL_SCHEDULED',
        message:
          'The plan is set to cancel. Keep the plan first, then change it.',
      });
    }
    if (target.id === row.planId) {
      if (row.pendingPlanId) {
        // "Keep <plan>": the downgrade is undone.
        await this.cancelScheduledChange(businessId, actor);
        return { status: 'changed', effectiveAt: now };
      }
      throw new BadRequestException({
        code: 'SAME_PLAN',
        message: 'This business is already on that plan.',
      });
    }
    if (target.id === row.pendingPlanId) {
      throw new BadRequestException({
        code: 'SAME_PLAN',
        message: 'That change is already scheduled.',
      });
    }

    const upgrade = target.priceMonthly.greaterThan(row.plan.priceMonthly);
    const subId = row.dodoSubscriptionId!;
    if (row.pendingPlanId) {
      await this.gatewayCall('cancel scheduled change', () =>
        this.gateway.cancelScheduledChange(subId),
      );
      await this.prisma.subscription.update({
        where: { id: row.id },
        data: { pendingPlanId: null, pendingPlanEffectiveAt: null },
      });
    }

    if (upgrade) {
      // Prorated now; the local plan changes on `subscription.plan_changed`.
      await this.gatewayCall('upgrade', () =>
        this.gateway.changePlan(subId, target.dodoProductId!, 'immediately'),
      );
      await this.audit(
        this.prisma,
        businessId,
        actor.id,
        'billing.plan_upgrade_requested',
        {
          fromPlan: row.plan.slug,
          toPlan: target.slug,
        },
      );
      return { status: 'changed', effectiveAt: now };
    }

    await this.gatewayCall('downgrade', () =>
      this.gateway.changePlan(
        subId,
        target.dodoProductId!,
        'next_billing_date',
      ),
    );
    let effectiveAt = row.currentPeriodEnd;
    try {
      const snap = await this.gateway.getSubscription(subId);
      if (snap.scheduledChange?.effectiveAt)
        effectiveAt = new Date(snap.scheduledChange.effectiveAt);
    } catch {
      // The period end is the scheduled date when Dodo can't be read back.
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.subscription.update({
        where: { id: row.id },
        data: { pendingPlanId: target.id, pendingPlanEffectiveAt: effectiveAt },
      });
      await this.audit(
        tx,
        businessId,
        actor.id,
        'billing.downgrade_scheduled',
        {
          fromPlan: row.plan.slug,
          toPlan: target.slug,
        },
      );
    });
    await this.lifecycle.invalidateBusiness(businessId);
    return { status: 'scheduled', effectiveAt };
  }

  async cancelScheduledChange(
    businessId: string,
    actor: BillingActor,
  ): Promise<void> {
    const row = await this.paidRow(businessId);
    this.assertPayer(row, actor);
    if (!row.pendingPlanId) {
      throw new BadRequestException({
        code: 'NO_SCHEDULED_CHANGE',
        message: 'There is no scheduled change.',
      });
    }
    await this.gatewayCall('cancel scheduled change', () =>
      this.gateway.cancelScheduledChange(row.dodoSubscriptionId!),
    );
    await this.prisma.$transaction(async (tx) => {
      await tx.subscription.update({
        where: { id: row.id },
        data: { pendingPlanId: null, pendingPlanEffectiveAt: null },
      });
      await this.audit(
        tx,
        businessId,
        actor.id,
        'billing.downgrade_cancelled',
        { plan: row.plan.slug },
      );
    });
    await this.lifecycle.invalidateBusiness(businessId);
  }

  // ── Cancel / resume (§4 step 8) ────────────────────────────────────────

  async cancel(
    businessId: string,
    actor: BillingActor,
  ): Promise<{ cancelAtPeriodEnd: boolean }> {
    const row = await this.paidRow(businessId);
    this.assertPayer(row, actor);
    if (row.cancelAtPeriodEnd) return { cancelAtPeriodEnd: true };
    await this.gatewayCall('cancel', () =>
      this.gateway.setCancelAtPeriodEnd(row.dodoSubscriptionId!, true),
    );
    await this.prisma.$transaction(async (tx) => {
      await tx.subscription.update({
        where: { id: row.id },
        data: { cancelAtPeriodEnd: true },
      });
      await this.audit(tx, businessId, actor.id, 'billing.cancel_scheduled', {
        plan: row.plan.slug,
      });
    });
    await this.lifecycle.invalidateBusiness(businessId);
    return { cancelAtPeriodEnd: true };
  }

  async resume(
    businessId: string,
    actor: BillingActor,
  ): Promise<{ cancelAtPeriodEnd: boolean }> {
    const row = await this.paidRow(businessId);
    this.assertPayer(row, actor);
    if (!row.cancelAtPeriodEnd) {
      throw new BadRequestException({
        code: 'NO_SCHEDULED_CHANGE',
        message: 'There is no scheduled cancellation to undo.',
      });
    }
    await this.gatewayCall('resume', () =>
      this.gateway.setCancelAtPeriodEnd(row.dodoSubscriptionId!, false),
    );
    await this.prisma.$transaction(async (tx) => {
      await tx.subscription.update({
        where: { id: row.id },
        data: { cancelAtPeriodEnd: false },
      });
      await this.audit(tx, businessId, actor.id, 'billing.cancel_undone', {
        plan: row.plan.slug,
      });
    });
    await this.lifecycle.invalidateBusiness(businessId);
    return { cancelAtPeriodEnd: false };
  }

  /**
   * Dodo's portal for **the caller's own** Dodo customer. A Dodo customer is
   * per payer and spans every business they pay for, so the portal never
   * opens another payer's customer (a previous owner's, or a franchisee's).
   */
  async portal(
    businessId: string,
    actor: BillingActor,
  ): Promise<{ url: string }> {
    const live = await this.prisma.subscription.findFirst({
      where: { restaurantId: businessId, status: { in: [...LIVE_STATUSES] } },
      select: { billingUserId: true, dodoCustomerId: true },
    });
    const customerId =
      (live?.billingUserId === actor.id ? live.dodoCustomerId : null) ??
      (
        await this.prisma.subscription.findFirst({
          where: { billingUserId: actor.id, dodoCustomerId: { not: null } },
          orderBy: { createdAt: 'desc' },
          select: { dodoCustomerId: true },
        })
      )?.dodoCustomerId;
    if (!customerId) {
      throw new BadRequestException({
        code: 'NO_BILLING_ACCOUNT',
        message:
          'There is no billing account yet. It is created at the first checkout.',
      });
    }
    return this.gatewayCall('portal', () =>
      this.gateway.createPortalSession(customerId),
    );
  }

  // ── Account list (pa21) ────────────────────────────────────────────────

  async listForOwner(
    userId: string,
    now = new Date(),
  ): Promise<AccountBillingResponseDto> {
    const owned = await this.prisma.restaurant.findMany({
      where: { ownerId: userId, status: { not: 'deleted' } },
      select: { id: true, name: true, type: true, slug: true },
      orderBy: { createdAt: 'asc' },
      take: 100,
    });
    const rows = await Promise.all(
      owned.map(async (b) => {
        const [e, row] = await Promise.all([
          resolveEntitlement(this.prisma, b.id, now),
          loadEntitlementRow(this.prisma, b.id, now),
        ]);
        const migrated = metaOf(row).migratedPrimary === true;
        return {
          businessId: b.id,
          name: b.name,
          type: b.type,
          slug: b.slug,
          plan: planRefDto(e.plan),
          entitled: e.entitled,
          status: e.status,
          source: e.source,
          currentPeriodEnd: e.periodEnd,
          cancelAtPeriodEnd: e.cancelAtPeriodEnd,
          trialEndsAt: e.trialEndsAt,
          compUntil: e.compUntil,
          pastDueEndsAt: e.pastDueEndsAt,
          pendingPlan: e.pendingPlan ? planRefDto(e.pendingPlan) : null,
          pendingPlanEffectiveAt: e.pendingPlanEffectiveAt,
          monthlyPaise:
            row && row.source === 'dodo' && e.entitled !== 'free'
              ? monthlyPaise(row.recurringAmountPaise, row.billingInterval)
              : 0,
          currency: row?.currency ?? 'INR',
          holdsMigratedPlan: migrated,
        };
      }),
    );

    const cfg = billingConfig();
    const grant = await this.prisma.trialGrant.findUnique({
      where: { ownerUserId: userId },
      include: { restaurant: { select: { id: true, name: true } } },
    });
    const trialPlan = await this.prisma.subscriptionPlan.findUnique({
      where: { slug: cfg.trialPlanSlug },
      select: { displayName: true },
    });
    const eligibility = grant
      ? { eligible: false, reason: 'trial_used' as const }
      : await this.lifecycle.trialEligibility(this.prisma, userId, { now });

    const comps = rows.filter(
      (r) => r.source === 'comp' && r.compUntil && r.compUntil > now,
    );
    const primary = rows.find((r) => r.holdsMigratedPlan);
    const primaryRow = primary
      ? await this.prisma.subscription.findFirst({
          where: {
            restaurantId: primary.businessId,
            status: { in: [...LIVE_STATUSES] },
          },
          select: { metadata: true },
        })
      : null;

    return {
      businesses: rows,
      trial: {
        used: !!grant,
        businessId: grant?.restaurant?.id ?? null,
        businessName: grant?.restaurant?.name ?? null,
        endsAt: grant ? (grant.endedAt ?? grant.endsAt) : null,
        ended: !!grant && (!!grant.endedAt || grant.endsAt <= now),
        available: eligibility.eligible && !!trialPlan,
        reason: eligibility.eligible ? null : (eligibility.reason ?? null),
        trialDays: cfg.trialDays,
        trialPlanName: trialPlan?.displayName ?? null,
      },
      migration:
        primary && comps.length > 0
          ? {
              primaryBusinessId: primary.businessId,
              primaryBusinessName: primary.name,
              planName: primary.plan.displayName,
              compUntil: comps[0].compUntil!,
              compBusinesses: comps.length,
              canMove: metaOf(primaryRow).planMoved !== true,
            }
          : null,
    };
  }

  /**
   * "Move this plan to…" (§3.2): during the comp period the owner may swap
   * which business holds the account-era Dodo subscription, once. Dodo's
   * metadata is PATCHed first; the two rows swap businesses in one
   * transaction (through NULL, so the one-live-row index never sees two).
   */
  async movePlan(
    userId: string,
    toBusinessId: string,
    now = new Date(),
  ): Promise<{ primaryBusinessId: string }> {
    const primary = await this.prisma.subscription.findFirst({
      where: {
        billingUserId: userId,
        source: 'dodo',
        status: { in: ['active', 'past_due'] },
        restaurant: { ownerId: userId },
        metadata: { path: ['migratedPrimary'], equals: true },
      },
    });
    if (!primary?.restaurantId || !primary.dodoSubscriptionId) {
      throw new ConflictException({
        code: 'NO_PAID_SUBSCRIPTION',
        message: 'There is no plan to move.',
      });
    }
    if (metaOf(primary).planMoved === true) {
      throw new ConflictException({
        code: 'PLAN_ALREADY_MOVED',
        message: 'The plan has already been moved once.',
      });
    }
    const comp = await this.prisma.subscription.findFirst({
      where: {
        restaurantId: toBusinessId,
        billingUserId: userId,
        source: 'comp',
        status: 'active',
        compUntil: { gt: now },
        restaurant: { ownerId: userId, status: 'active' },
      },
    });
    if (!comp) {
      throw new ConflictException({
        code: 'NO_PAID_SUBSCRIPTION',
        message:
          'The plan can only move to another of your businesses on the free period.',
      });
    }
    const from = primary.restaurantId;
    await this.gatewayCall('metadata update', () =>
      this.gateway.updateMetadata(primary.dodoSubscriptionId!, {
        restaurant_id: toBusinessId,
        billing_user_id: userId,
      }),
    );
    await this.prisma.$transaction(async (tx) => {
      await this.lockBusiness(tx, from);
      await this.lockBusiness(tx, toBusinessId);
      await tx.subscription.update({
        where: { id: comp.id },
        data: { restaurantId: null },
      });
      await tx.subscription.update({
        where: { id: primary.id },
        data: {
          restaurantId: toBusinessId,
          metadata: {
            ...metaOf(primary),
            planMoved: true,
            movedFrom: from,
          } as Prisma.InputJsonValue,
          ...carryBillingDetails(comp),
        },
      });
      await tx.subscription.update({
        where: { id: comp.id },
        data: { restaurantId: from, ...carryBillingDetails(primary) },
      });
      for (const id of [from, toBusinessId]) {
        await this.audit(tx, id, userId, 'billing.plan_moved', {
          from,
          to: toBusinessId,
        });
      }
    });
    await this.lifecycle.invalidateBusiness(from);
    await this.lifecycle.invalidateBusiness(toBusinessId);
    return { primaryBusinessId: toBusinessId };
  }
}

const carryBillingSelect = {
  taxId: true,
  billingLegalName: true,
  billingStateCode: true,
  billingPincode: true,
} as const;
