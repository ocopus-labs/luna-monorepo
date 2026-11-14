import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GoneException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma, Subscription, SubscriptionPlan } from '@prisma/client';
import { INDIAN_STATES, findIndianState } from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma';
import {
  billingConfig,
  DAY_MS,
  LIVE_STATUSES,
  recordMrr,
  writePlatformAudit,
  limitForApi,
  loadEntitlementRow,
  monthlyPaise,
  mrrOfRow,
  PLAN_MOVED_CAUSE,
  openBillingField,
  sealBillingField,
  gstinStateMismatchMessage,
  normaliseGstin,
  resolveEntitlement,
  gatewayOfRow,
  hasGatewaySubscription,
  isDodoRow,
  isGatewayBilled,
  isRazorpayRow,
  type Entitlement,
  type PlanRef,
} from 'src/lib/billing';
import { primaryFrontendUrl } from 'src/lib/common/utils';
import { validateRegistrationNumber } from 'src/modules/tax';
import { PlatformInvoiceService } from '../platform-invoice';
import { BILLING_GATEWAY, type BillingGateway } from './billing-gateway';
import { PlanService } from './plan.service';
import { RzpCheckoutService } from './razorpay/rzp-checkout.service';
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
  BusinessCheckoutResponseDto,
  ChangePlanResultDto,
  CheckoutConfirmDto,
  CheckoutConfirmResponseDto,
  UpdateBillingDetailsDto,
} from './dto/business-billing.dto';

type Tx = Prisma.TransactionClient;

/** A checkout started this recently blocks a second one (double billing). */
const CHECKOUT_HOLD_MS = 30 * 60 * 1000;
const INVOICE_PAGE = 20;

/** The platform admin behind an admin billing action (§4 step 15). */
export interface AdminBillingActor {
  adminId: string;
  ipAddress?: string | null;
  userAgent?: string | null;
}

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
    aiMessagesPerPeriod: limitForApi(plan.aiMessagesPerPeriod),
    maxDevices: limitForApi(plan.maxDevices),
    campaignEmailsPerPeriod: limitForApi(plan.campaignEmailsPerPeriod),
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
    private readonly rzpCheckout: RzpCheckoutService,
  ) {}

  /**
   * Razorpay rows are mandates: plan changes, cancel and resume are new
   * subscriptions or deferred cancels (phase C, BE-RZP-11/-12). Until then
   * the Dodo in-place calls must never run for them.
   */
  private refuseRazorpay(
    row: Pick<Subscription, 'source' | 'razorpaySubscriptionId'>,
  ) {
    if (isRazorpayRow(row)) {
      throw new ConflictException({
        code: 'BILLING_CHANGE_UNAVAILABLE',
        message:
          'Changing or cancelling an AutoPay plan here opens soon. Write to support and we will do it for you; you can also cancel the AutoPay from your UPI app or bank.',
        details: { gateway: 'razorpay' },
      });
    }
  }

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
        businessId,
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
   * row early: that would drop the business to Free mid-period. `now` is
   * the caller's clock, so the paid-period test uses the request's instant.
   */
  private async liveRow(
    tx: Tx,
    businessId: string,
    now: Date,
  ): Promise<Subscription> {
    const current = await loadEntitlementRow(tx, businessId, now);
    if (current) return current;
    const business = await tx.business.findUnique({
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
      this.prisma.business.findUnique({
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
      businessId: e.businessId,
      subscriptionId: e.subscriptionId,
      plan: planRefDto(e.plan),
      billedPlan: planRefDto(e.rowPlan),
      tier: e.tier,
      grants: e.grants,
      grantedTier: e.grantedTier,
      grantsValidUntil: e.grantsValidUntil,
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
        row && isGatewayBilled(row) && row.recurringAmountPaise
          ? monthlyPaise(row.recurringAmountPaise, row.billingInterval)
          : null,
      currency: row?.currency ?? 'INR',
      // The hosted portal is Dodo's; Razorpay has none (§4.4).
      hasBillingAccount: !!e.dodoCustomerId && !isRazorpayRow(row),
      hasPaidSubscription: e.hasGatewaySubscription,
      canManage,
      ownerName: business.owner?.name ?? null,
      trialIneligibleReason:
        reason === 'trial_used' ||
        reason === 'gstin_used' ||
        reason === 'unverified_new_account'
          ? reason
          : null,
      ownInvoicesRequired: !billingConfig().merchantOfRecord,
      gateway: gatewayOfRow(row),
      razorpay: RzpCheckoutService.stateOf(row, now),
    };
  }

  /**
   * This business's subscription payments, newest first, 20 a page. Each
   * carries the GST document for it: Dodo's own invoice while Dodo is
   * merchant of record (`issuer: 'dodo'`, `invoiceUrl`), or ours with its
   * credit notes (`issuer: 'ocopus'`, `document`, BE-INV-09).
   */
  async listInvoices(
    businessId: string,
    cursor?: string,
  ): Promise<BillingInvoicesResponseDto> {
    const rows = await this.prisma.subscriptionPayment.findMany({
      where: { businessId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: INVOICE_PAGE + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      include: {
        platformInvoices: {
          where: { businessId },
          orderBy: [{ issuedAt: 'asc' }, { number: 'asc' }],
        },
      },
    });
    const page = rows.slice(0, INVOICE_PAGE);
    return {
      invoices: page.map((p) => {
        const doc = p.platformInvoices.find((d) => d.kind === 'invoice');
        return {
          id: p.id,
          status: p.status === 'succeeded' ? 'succeeded' : 'failed',
          paidAt: p.paidAt,
          createdAt: p.createdAt,
          amountPaise: p.amountPaise,
          taxPaise: p.taxPaise,
          refundedPaise: p.refundedPaise,
          currency: p.currency,
          // Fixed at capture (`invoiced_by`); ours without a document yet
          // is a parked issue the web shows as "being prepared".
          issuer: doc || p.invoicedBy === 'ocopus' ? 'ocopus' : 'dodo',
          invoiceUrl: doc ? null : p.invoiceUrl,
          document: doc ? PlatformInvoiceService.summary(doc) : null,
          creditNotes: p.platformInvoices
            .filter((d) => d.kind === 'credit_note')
            .map((d) => PlatformInvoiceService.summary(d)),
        };
      }),
      nextCursor: rows.length > INVOICE_PAGE ? page[page.length - 1].id : null,
    };
  }

  async getBillingDetails(businessId: string): Promise<BillingDetailsDto> {
    const [row, business] = await Promise.all([
      this.prisma.subscription.findFirst({
        where: { businessId, status: { in: [...LIVE_STATUSES] } },
        select: carryBillingSelect,
      }),
      this.prisma.business.findUnique({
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
        row.billingPincode ||
        row.billingAddressLine1 ||
        row.billingCity);
    if (saved) {
      return {
        legalName: openBillingField(row.billingLegalName),
        gstin: openBillingField(row.taxId),
        stateCode: row.billingStateCode,
        addressLine1: openBillingField(row.billingAddressLine1),
        city: row.billingCity,
        pincode: row.billingPincode,
        prefilled: false,
      };
    }
    // Prefill from the business's tax settings and address (§3.7).
    const settings = (business.settings ?? {}) as Record<string, unknown>;
    const tax = (settings.tax ?? {}) as Record<string, unknown>;
    const address = (business.address ?? {}) as Record<string, unknown>;
    const text = (v: unknown, max: number) =>
      typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null;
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
    // The registered legal name ("… Hospitality LLP"), as e-invoices use it;
    // the trade name only when tax settings have none (CQ-28, RE-9).
    return {
      legalName: text(tax.legalName, 120) ?? business.name,
      gstin,
      stateCode: state?.gstCode ?? (gstin ? gstin.slice(0, 2) : null),
      addressLine1: text(address.street, 200),
      city: text(address.city, 80),
      pincode,
      prefilled: true,
    };
  }

  /**
   * Save the GST billing details (BE-INV-12). They go on future invoices
   * only: an issued invoice keeps its snapshot. The state is required (it is
   * the place of supply for a B2C buyer); a GSTIN is optional (B2C), and
   * with one the state must be the GSTIN's and the address is required.
   * Field errors are `BILLING_DETAILS_INVALID` with `details.field`.
   */
  async updateBillingDetails(
    businessId: string,
    actor: BillingActor,
    dto: UpdateBillingDetailsDto,
    now: Date = new Date(),
  ): Promise<BillingDetailsDto> {
    const invalid = (field: string, message: string) =>
      new BadRequestException({
        code: 'BILLING_DETAILS_INVALID',
        message,
        details: { field },
      });
    const gstin = normaliseGstin(dto.gstin);
    if (gstin) {
      const check = validateRegistrationNumber('gst_india', gstin);
      if (!check.valid) {
        throw invalid('gstin', check.error || 'That GSTIN is not valid.');
      }
    }
    const stateCode = dto.stateCode || null;
    if (!stateCode || !stateName(stateCode)) {
      throw invalid(
        'stateCode',
        'Choose the state the business is registered in.',
      );
    }
    if (gstin && gstin.slice(0, 2) !== stateCode) {
      throw invalid('stateCode', gstinStateMismatchMessage(gstin.slice(0, 2)));
    }
    const addressLine1 = dto.addressLine1?.trim() || null;
    const city = dto.city?.trim() || null;
    if (gstin && !addressLine1) {
      throw invalid(
        'addressLine1',
        'Enter the address on the GST registration. It goes on the tax invoice.',
      );
    }
    if (gstin && !city) {
      throw invalid('city', 'Enter the city on the GST registration.');
    }
    const details = {
      taxId: gstin,
      billingLegalName: dto.legalName?.trim() || null,
      billingStateCode: stateCode,
      billingPincode: dto.pincode || null,
      billingAddressLine1: addressLine1,
      billingCity: city,
    };

    const row = await this.prisma.$transaction((tx) =>
      this.liveRow(tx, businessId, now),
    );
    // A gateway-billed plan's buyer is its payer. Only Dodo gets a PATCH:
    // Razorpay never needs the GSTIN, it only goes on our invoice (§3).
    if (hasGatewaySubscription(row)) this.assertPayer(row, actor);
    if (isDodoRow(row)) {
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
          billingAddressLine1: sealBillingField(details.billingAddressLine1),
        },
      });
      await this.audit(tx, businessId, actor.id, 'billing.details_updated', {
        hasGstin: !!gstin,
        stateCode,
        hasAddress: !!addressLine1,
      });
    });
    // Farming defence: a GSTIN that already had a trial ends this one.
    if (gstin) {
      const owner = await this.prisma.business.findUnique({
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
      addressLine1: details.billingAddressLine1,
      city: details.billingCity,
      pincode: details.billingPincode,
      prefilled: false,
    };
  }

  // ── Checkout (§4 step 3) ───────────────────────────────────────────────

  /**
   * Start a paid plan. New checkouts go to the configured gateway
   * (`BILLING_GATEWAY`): Razorpay (or its fake) returns a Checkout.js
   * session (BE-RZP-05); Dodo returns its hosted checkout URL.
   */
  async checkout(
    businessId: string,
    actor: BillingActor,
    planSlug: string,
    interval: 'month' | 'year' = 'month',
    now = new Date(),
  ): Promise<BusinessCheckoutResponseDto> {
    if (billingConfig().razorpayCheckout) {
      return this.rzpCheckout.checkout(
        businessId,
        actor,
        planSlug,
        interval,
        now,
      );
    }
    if (interval !== 'month') {
      throw new BadRequestException({
        code: 'PLAN_NOT_PURCHASABLE',
        message: 'Yearly billing opens with the new payment provider.',
      });
    }
    const { checkoutUrl } = await this.dodoCheckout(
      businessId,
      actor,
      planSlug,
      now,
    );
    return { gateway: 'dodo', checkoutUrl, razorpay: null };
  }

  /** The Checkout.js handler response: verified, UX state only (BE-RZP-06). */
  confirmCheckout(
    businessId: string,
    actor: BillingActor,
    dto: CheckoutConfirmDto,
  ): Promise<CheckoutConfirmResponseDto> {
    return this.rzpCheckout.confirm(businessId, actor, dto);
  }

  private async dodoCheckout(
    businessId: string,
    actor: BillingActor,
    planSlug: string,
    now: Date,
  ): Promise<{ checkoutUrl: string }> {
    const plan = await this.plans.getPurchasablePlan(planSlug, {
      gateway: 'dodo',
    });

    // Step 1, under the business lock: refuse a paying business, reuse or
    // refuse a checkout already in flight, and mark ours.
    const claim = await this.prisma.$transaction(async (tx) => {
      await this.lockBusiness(tx, businessId);
      const row = await this.liveRow(tx, businessId, now);
      if (isGatewayBilled(row)) {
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
      where: { businessId, status: { in: [...LIVE_STATUSES] } },
      include: { plan: true },
    });
    if (!row || !hasGatewaySubscription(row)) {
      throw new ConflictException({
        code: 'NO_PAID_SUBSCRIPTION',
        message:
          'This business has no paid plan to change. Choose a plan to start one.',
      });
    }
    // In-place changes, cancel and resume below are Dodo's (capabilities).
    this.refuseRazorpay(row);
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
    const row = await this.paidRow(businessId);
    const target = await this.plans.getPurchasablePlan(planSlug, {
      gateway: 'dodo',
    });
    this.assertPayer(row, actor);
    return this.applyPlanChange(row, target, now, {
      keep: () => this.cancelScheduledChange(businessId, actor),
      record: (db, action, details) =>
        this.audit(db, businessId, actor.id, action, details),
    });
  }

  /**
   * One plan change, the owner's or an admin's (§4 steps 11–12, D8): the
   * same refusals (past due, cancel scheduled, same plan), the same Dodo
   * calls (upgrade prorated now, local plan moves on `plan_changed`;
   * downgrade scheduled at the next billing date and stored only after Dodo
   * answered 200). `record` writes the audit rows for whoever acted.
   */
  private async applyPlanChange(
    row: Subscription & { plan: SubscriptionPlan },
    target: SubscriptionPlan,
    now: Date,
    hooks: {
      keep: () => Promise<void>;
      record: (
        db: Pick<Tx, 'auditLog' | 'platformAuditLog'>,
        action: string,
        details: Record<string, string | number | boolean | null>,
      ) => Promise<void>;
    },
  ): Promise<ChangePlanResultDto> {
    const businessId = row.businessId;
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
        await hooks.keep();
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
      await this.prisma.$transaction((tx) =>
        hooks.record(tx, 'billing.plan_upgrade_requested', {
          fromPlan: row.plan.slug,
          toPlan: target.slug,
        }),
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
      await hooks.record(tx, 'billing.downgrade_scheduled', {
        fromPlan: row.plan.slug,
        toPlan: target.slug,
      });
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
      where: { businessId, status: { in: [...LIVE_STATUSES] } },
      select: {
        billingUserId: true,
        dodoCustomerId: true,
        source: true,
        razorpaySubscriptionId: true,
      },
    });
    if (isRazorpayRow(live)) {
      // Razorpay has no hosted portal (§4.4, BE-RZP-21): the billing page
      // shows the payment method and invoices itself.
      throw new GoneException({
        code: 'ENDPOINT_RETIRED',
        message:
          'AutoPay plans have no billing portal: invoices and the payment method are on this page.',
        details: {
          replacement: 'GET /business/:businessId/billing/subscription',
        },
      });
    }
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

  // ── Admin billing actions (§4 step 15, BE-PA-10) ──────────────────────
  //
  // The same service, the same Dodo calls and the same refusals as the
  // owner's; never a raw status/period write. Every action needs a reason
  // and writes the tenant audit row (so the business's own log shows it) and
  // a platform audit row, in the transaction of the local change. A row with
  // a Dodo id changes locally only after Dodo answered 200.

  private async adminRow(
    subscriptionId: string,
  ): Promise<Subscription & { plan: SubscriptionPlan }> {
    const row = await this.prisma.subscription.findUnique({
      where: { id: subscriptionId },
      include: { plan: true },
    });
    if (!row) throw new NotFoundException('Subscription not found');
    if (!(LIVE_STATUSES as readonly string[]).includes(row.status)) {
      throw new ConflictException({
        code: 'NO_PAID_SUBSCRIPTION',
        message:
          "This subscription has ended. Act on the business's current plan instead.",
      });
    }
    return row;
  }

  /**
   * The row again, under the business lock, inside the transaction: what
   * was read before the lock may have changed (a checkout landing, another
   * admin). It must still be the same live, Dodo-less row.
   */
  private async relock(
    tx: Tx,
    row: Pick<Subscription, 'id' | 'businessId'>,
  ): Promise<Subscription> {
    await this.lockBusiness(tx, row.businessId);
    const fresh = await tx.subscription.findUnique({ where: { id: row.id } });
    if (
      !fresh ||
      !(LIVE_STATUSES as readonly string[]).includes(fresh.status) ||
      hasGatewaySubscription(fresh)
    ) {
      throw new ConflictException({
        code: 'NO_PAID_SUBSCRIPTION',
        message:
          'This subscription changed while you were working on it. Reload and try again.',
      });
    }
    return fresh;
  }

  private adminRecorder(
    row: Pick<Subscription, 'id' | 'businessId'>,
    admin: AdminBillingActor,
    reason: string,
  ) {
    return async (
      db: Pick<Tx, 'auditLog' | 'platformAuditLog'>,
      action: string,
      details: Record<string, string | number | boolean | null>,
    ) => {
      await this.audit(db, row.businessId, admin.adminId, action, {
        ...details,
        byPlatformAdmin: true,
      });
      await writePlatformAudit(db, {
        actorUserId: admin.adminId,
        action: `admin.${action}`,
        targetType: 'subscription',
        targetId: row.id,
        businessId: row.businessId,
        reason,
        after: details,
        ip: admin.ipAddress ?? null,
        userAgent: admin.userAgent ?? null,
      });
    };
  }

  private requireReason(reason: string | undefined | null): string {
    const r = (reason ?? '').trim();
    if (r.length < 3) {
      throw new BadRequestException({
        code: 'BAD_REQUEST',
        message: 'Give a reason (it goes on the audit log).',
        details: { field: 'reason' },
      });
    }
    return r.slice(0, 500);
  }

  /**
   * Admin cancel. `period_end` (default): Dodo's `cancel_at_next_billing_date`,
   * then ours. `immediate`: Dodo cancels now, then the row closes and a Free
   * row opens in one transaction (with the MRR churn). A comp, admin comp or
   * trial row has no Dodo subscription: only `immediate` applies, and it
   * ends the complimentary period or trial now.
   */
  async adminCancel(
    subscriptionId: string,
    mode: 'period_end' | 'immediate',
    reasonIn: string,
    admin: AdminBillingActor,
    now = new Date(),
  ): Promise<{ status: string; cancelAtPeriodEnd: boolean }> {
    const reason = this.requireReason(reasonIn);
    const row = await this.adminRow(subscriptionId);
    const record = this.adminRecorder(row, admin, reason);

    if (!hasGatewaySubscription(row)) {
      if (row.source === 'free') {
        throw new ConflictException({
          code: 'NO_PAID_SUBSCRIPTION',
          message: 'This business is on Free: there is nothing to cancel.',
        });
      }
      if (mode !== 'immediate') {
        throw new BadRequestException({
          code: 'BAD_REQUEST',
          message:
            'A complimentary plan or trial has no billing period to end at: it ends on its own date, or cancel it now.',
        });
      }
      await this.prisma.$transaction(async (tx) => {
        await this.relock(tx, row);
        await this.lifecycle.lapseToFree(
          tx,
          row.businessId,
          row.source === 'trial' ? 'expired' : 'canceled',
          now,
        );
        if (row.source === 'trial') {
          await tx.trialGrant.updateMany({
            where: { businessId: row.businessId, endedAt: null },
            data: { endedAt: now, endReason: 'admin_cancel' },
          });
        }
        await record(tx, 'billing.cancel_immediate', {
          plan: row.plan.slug,
          source: row.source,
        });
      });
      await this.lifecycle.invalidateBusiness(row.businessId);
      return { status: 'canceled', cancelAtPeriodEnd: false };
    }

    this.refuseRazorpay(row);
    const subId = row.dodoSubscriptionId;
    if (mode === 'period_end') {
      if (row.cancelAtPeriodEnd) {
        return { status: row.status, cancelAtPeriodEnd: true };
      }
      await this.gatewayCall('cancel', () =>
        this.gateway.setCancelAtPeriodEnd(subId, true),
      );
      await this.prisma.$transaction(async (tx) => {
        await tx.subscription.update({
          where: { id: row.id },
          data: { cancelAtPeriodEnd: true },
        });
        await record(tx, 'billing.cancel_scheduled', { plan: row.plan.slug });
      });
      await this.lifecycle.invalidateBusiness(row.businessId);
      return { status: row.status, cancelAtPeriodEnd: true };
    }

    await this.gatewayCall('cancel now', () => this.gateway.cancelNow(subId));
    await this.prisma.$transaction(async (tx) => {
      await this.lockBusiness(tx, row.businessId);
      // Dodo confirmed: the paid row closes now and Free opens (§4 step 9,
      // "immediate (admin) cancel: Free row now"). The `cancelled` event
      // that follows finds the row already terminal.
      await this.lifecycle.lapseToFree(tx, row.businessId, 'canceled', now);
      await tx.subscription.update({
        where: { id: row.id },
        data: {
          pendingPlanId: null,
          pendingPlanEffectiveAt: null,
          lastEventAt: now,
        },
      });
      await recordMrr(tx, {
        businessId: row.businessId,
        subscriptionId: row.id,
        after: 0,
        currency: row.currency,
        occurredAt: now,
        cause: 'admin.cancel_immediate',
      });
      await record(tx, 'billing.cancel_immediate', {
        plan: row.plan.slug,
        source: row.source,
      });
    });
    await this.lifecycle.invalidateBusiness(row.businessId);
    return { status: 'canceled', cancelAtPeriodEnd: false };
  }

  /** Admin change plan: the owner's rules and Dodo calls (D8), any payer. */
  async adminChangePlan(
    subscriptionId: string,
    planSlug: string,
    reasonIn: string,
    admin: AdminBillingActor,
    now = new Date(),
  ): Promise<ChangePlanResultDto> {
    const reason = this.requireReason(reasonIn);
    const row = await this.adminRow(subscriptionId);
    this.refuseRazorpay(row);
    if (!isDodoRow(row)) {
      throw new ConflictException({
        code: 'NO_PAID_SUBSCRIPTION',
        message:
          'Only a paid (Dodo) plan can be changed here. For a complimentary plan, comp the business on the new plan.',
      });
    }
    if (planSlug === 'free') {
      throw new BadRequestException({
        code: 'PLAN_NOT_PURCHASABLE',
        message: 'To move to Free, cancel the plan.',
      });
    }
    const target = await this.plans.getAdminTargetPlan(planSlug);
    if (target.currency !== row.currency) {
      throw new BadRequestException({
        code: 'PLAN_NOT_PURCHASABLE',
        message: `That plan bills in ${target.currency}; this subscription bills in ${row.currency}.`,
      });
    }
    const record = this.adminRecorder(row, admin, reason);
    return this.applyPlanChange(row, target, now, {
      keep: async () => {
        await this.gatewayCall('cancel scheduled change', () =>
          this.gateway.cancelScheduledChange(row.dodoSubscriptionId!),
        );
        await this.prisma.$transaction(async (tx) => {
          await tx.subscription.update({
            where: { id: row.id },
            data: { pendingPlanId: null, pendingPlanEffectiveAt: null },
          });
          await record(tx, 'billing.downgrade_cancelled', {
            plan: row.plan.slug,
          });
        });
        await this.lifecycle.invalidateBusiness(row.businessId);
      },
      record,
    });
  }

  /**
   * Admin extend trial (§4 step 15): app-side `trial_end` only, once, to at
   * most `maxTrialDays` (30) in total. Never touches a paid row.
   */
  async adminExtendTrial(
    subscriptionId: string,
    days: number,
    reasonIn: string,
    admin: AdminBillingActor,
    now = new Date(),
  ): Promise<{ trialEndsAt: Date }> {
    const reason = this.requireReason(reasonIn);
    const row = await this.adminRow(subscriptionId);
    const refuse = (why: string, message: string) =>
      new ConflictException({
        code: 'TRIAL_EXTENSION_INVALID',
        message,
        details: { reason: why },
      });
    if (row.status !== 'trialing' || !row.trialEnd || row.trialEnd <= now) {
      throw refuse('not_trialing', 'This business is not on a trial.');
    }
    if (metaOf(row).trialExtended === true) {
      throw refuse(
        'already_extended',
        'This trial has already been extended once.',
      );
    }
    if (!Number.isInteger(days) || days < 1) {
      throw refuse('days', 'Extend by at least one day.');
    }
    const start = row.trialStart ?? row.createdAt;
    const max = billingConfig().maxTrialDays;
    const trialEnd = new Date(row.trialEnd.getTime() + days * DAY_MS);
    if (trialEnd.getTime() - start.getTime() > max * DAY_MS) {
      throw refuse(
        'too_long',
        `A trial can last at most ${max} days in total.`,
      );
    }
    await this.prisma.$transaction(async (tx) => {
      const fresh = await this.relock(tx, row);
      if (
        fresh.status !== 'trialing' ||
        metaOf(fresh).trialExtended === true ||
        fresh.trialEnd?.getTime() !== row.trialEnd!.getTime()
      ) {
        throw refuse(
          'already_extended',
          'This trial changed while you were working on it. Reload and try again.',
        );
      }
      await tx.subscription.update({
        where: { id: row.id },
        data: {
          trialEnd,
          metadata: {
            ...metaOf(fresh),
            trialExtended: true,
          } as Prisma.InputJsonValue,
        },
      });
      await tx.trialGrant.updateMany({
        where: { businessId: row.businessId, endedAt: null },
        data: { endsAt: trialEnd },
      });
      await this.adminRecorder(row, admin, reason)(
        tx,
        'billing.trial_extended',
        { days, trialEndsAt: trialEnd.toISOString() },
      );
    });
    await this.lifecycle.invalidateBusiness(row.businessId);
    return { trialEndsAt: trialEnd };
  }

  /**
   * Admin comp (§4 step 15): the business gets `planSlug` free until
   * `until` (`source = admin`, no Dodo). Refused while Dodo bills the
   * business (`ALREADY_SUBSCRIBED`: cancel or change that instead). The
   * current Free/trial/comp row closes and the comp row opens in one
   * transaction; at `comp_until` the expiry job drops it to Free.
   */
  async adminComp(
    subscriptionId: string,
    input: { planSlug: string; until: Date },
    reasonIn: string,
    admin: AdminBillingActor,
    now = new Date(),
  ): Promise<{ subscriptionId: string; compUntil: Date }> {
    const reason = this.requireReason(reasonIn);
    const row = await this.adminRow(subscriptionId);
    if (hasGatewaySubscription(row)) {
      throw new ConflictException({
        code: 'ALREADY_SUBSCRIBED',
        message:
          'A payment gateway bills this business: cancel or change that plan instead of a comp.',
      });
    }
    const until = input.until;
    if (
      !(until instanceof Date) ||
      Number.isNaN(until.getTime()) ||
      until <= now ||
      until.getTime() - now.getTime() > 366 * DAY_MS
    ) {
      throw new BadRequestException({
        code: 'COMP_INVALID',
        message: 'Choose an end date in the future, at most a year away.',
        details: { field: 'until' },
      });
    }
    const plan = await this.prisma.subscriptionPlan.findUnique({
      where: { slug: input.planSlug },
    });
    if (!plan || plan.status !== 'active' || plan.slug === 'free') {
      throw new BadRequestException({
        code: 'COMP_INVALID',
        message: 'Choose an active paid plan to comp.',
        details: { field: 'planSlug' },
      });
    }
    const created = await this.prisma.$transaction(async (tx) => {
      await this.relock(tx, row);
      await tx.subscription.update({
        where: { id: row.id },
        data: {
          status: row.source === 'trial' ? 'expired' : 'canceled',
          endedAt: now,
          ...(row.source === 'trial' ? {} : { canceledAt: now }),
          cancelAtPeriodEnd: false,
        },
      });
      if (row.source === 'trial') {
        await tx.trialGrant.updateMany({
          where: { businessId: row.businessId, endedAt: null },
          data: { endedAt: now, endReason: 'admin_comp' },
        });
      }
      const comp = await tx.subscription.create({
        data: {
          businessId: row.businessId,
          billingUserId: row.billingUserId,
          planId: plan.id,
          status: 'active',
          source: 'admin',
          compUntil: until,
          ...carryBillingDetails(row),
        },
      });
      // The plan grants again: no read-only grace on extras.
      await tx.business.update({
        where: { id: row.businessId },
        data: { featureGraceExpiresAt: null },
      });
      await this.adminRecorder(comp, admin, reason)(tx, 'billing.comp', {
        plan: plan.slug,
        fromPlan: row.plan.slug,
        fromSource: row.source,
        compUntil: until.toISOString(),
      });
      return comp;
    });
    await this.lifecycle.invalidateBusiness(row.businessId);
    return { subscriptionId: created.id, compUntil: until };
  }

  // ── Account list (pa21) ────────────────────────────────────────────────

  async listForOwner(
    userId: string,
    now = new Date(),
  ): Promise<AccountBillingResponseDto> {
    const owned = await this.prisma.business.findMany({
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
            row && isGatewayBilled(row) && e.entitled !== 'free'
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
      include: { business: { select: { id: true, name: true } } },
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
            businessId: primary.businessId,
            status: { in: [...LIVE_STATUSES] },
          },
          select: { metadata: true },
        })
      : null;

    return {
      businesses: rows,
      trial: {
        used: !!grant,
        businessId: grant?.business?.id ?? null,
        businessName: grant?.business?.name ?? null,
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
        source: 'dodo', // dodo-only: the account-era Dodo plan (§3.2)
        status: { in: ['active', 'past_due'] },
        business: { ownerId: userId },
        metadata: { path: ['migratedPrimary'], equals: true },
      },
    });
    if (!primary?.businessId || !primary.dodoSubscriptionId) {
      // dodo-only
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
        businessId: toBusinessId,
        billingUserId: userId,
        source: 'comp',
        status: 'active',
        compUntil: { gt: now },
        business: { ownerId: userId, status: 'active' },
      },
    });
    if (!comp) {
      throw new ConflictException({
        code: 'NO_PAID_SUBSCRIPTION',
        message:
          'The plan can only move to another of your businesses on the free period.',
      });
    }
    const from = primary.businessId;
    await this.gatewayCall('metadata update', () =>
      this.gateway.updateMetadata(primary.dodoSubscriptionId!, {
        restaurant_id: toBusinessId,
        billing_user_id: userId,
      }),
    );
    await this.prisma.$transaction(async (tx) => {
      await this.lockBusiness(tx, from);
      await this.lockBusiness(tx, toBusinessId);
      // `business_id` is NOT NULL, so the rows can't pass through NULL:
      // the comp row on the target closes, the paid row moves there, and a
      // new comp row (same plan and end) opens on the old business. Each
      // step keeps at most one live row per business (the partial index).
      await tx.subscription.update({
        where: { id: comp.id },
        data: {
          status: 'canceled',
          canceledAt: now,
          endedAt: now,
          metadata: {
            ...metaOf(comp),
            closedBy: 'plan_move',
          } as Prisma.InputJsonValue,
        },
      });
      await tx.subscription.update({
        where: { id: primary.id },
        data: {
          businessId: toBusinessId,
          metadata: {
            ...metaOf(primary),
            planMoved: true,
            movedFrom: from,
          } as Prisma.InputJsonValue,
          ...carryBillingDetails(comp),
        },
      });
      await tx.subscription.create({
        data: {
          businessId: from,
          billingUserId: comp.billingUserId,
          planId: comp.planId,
          status: 'active',
          source: 'comp',
          compUntil: comp.compUntil,
          billingInterval: comp.billingInterval,
          currency: comp.currency,
          ...carryBillingDetails(primary),
          metadata: {
            movedFrom: toBusinessId,
          } as Prisma.InputJsonValue,
        },
      });
      // The MRR moves with the subscription (§7 P2): the old business drops
      // to 0 and the new one rises by the same amount, at the same instant,
      // both tagged as a plan move so the metrics report a transfer, not a
      // churn plus a new business.
      // The pair must net to zero: the new business gets exactly what the
      // ledger says the old one had (re-read under the lock). If the ledger
      // disagrees with the row, the reconcile flags it; the move never
      // invents movement.
      const fresh = await tx.subscription.findUnique({
        where: { id: primary.id },
        select: {
          status: true,
          source: true,
          recurringAmountPaise: true,
          billingInterval: true,
        },
      });
      const lastFrom = await tx.subscriptionMrrEvent.findFirst({
        where: { businessId: from },
        orderBy: [{ occurredAt: 'desc' }, { createdAt: 'desc' }],
        select: { mrrAfterPaise: true },
      });
      const moved = lastFrom
        ? lastFrom.mrrAfterPaise
        : fresh
          ? mrrOfRow(fresh)
          : 0;
      await recordMrr(tx, {
        businessId: from,
        subscriptionId: primary.id,
        after: 0,
        currency: primary.currency,
        occurredAt: now,
        cause: PLAN_MOVED_CAUSE,
      });
      await recordMrr(tx, {
        businessId: toBusinessId,
        subscriptionId: primary.id,
        after: moved,
        currency: primary.currency,
        occurredAt: now,
        cause: PLAN_MOVED_CAUSE,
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
  billingAddressLine1: true,
  billingCity: true,
} as const;
