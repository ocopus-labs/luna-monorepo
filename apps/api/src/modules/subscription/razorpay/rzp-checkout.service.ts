import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import type { Prisma, Subscription, SubscriptionPlan } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import {
  billingConfig,
  isGatewayBilled,
  hasAuthorizedConversion,
  loadEntitlementRow,
  rzpPlanAmountPaiseFor,
  rzpPlanMatches,
  trialConversionStartAt,
} from 'src/lib/billing';
import {
  RZP_BILLING_GATEWAY,
  type BillingGatewayV2,
  type GatewaySubscriptionV2,
} from '../billing-gateway';
import { PlanService } from '../plan.service';
import { SubscriptionService } from '../subscription.service';
import type {
  BusinessCheckoutResponseDto,
  CheckoutConfirmDto,
  CheckoutConfirmResponseDto,
  RazorpayBillingStateDto,
  RazorpayCheckoutStateDto,
} from '../dto/business-billing.dto';
import { FakeRazorpayGateway } from './fake-razorpay-gateway';
import {
  RzpBillingWebhookService,
  currentBillingEnv,
} from './rzp-billing-webhook.service';

type Tx = Prisma.TransactionClient;
type Json = Record<string, unknown>;

export interface RzpBillingActor {
  id: string;
  email: string;
  name?: string | null;
}

/** `metadata.pendingCheckout` for a Razorpay checkout. */
interface RzpPendingCheckout {
  gateway: 'razorpay';
  planSlug: string;
  interval: 'month' | 'year';
  at: string;
  subscriptionId: string | null;
  shortUrl: string | null;
  firstChargeAt: string | null;
  expiresAt: string;
  confirmedAt?: string | null;
}

function metaOf(row: Pick<Subscription, 'metadata'> | null): Json {
  return row?.metadata &&
    typeof row.metadata === 'object' &&
    !Array.isArray(row.metadata)
    ? row.metadata
    : {};
}

function pendingOf(
  row: Pick<Subscription, 'metadata'> | null,
): RzpPendingCheckout | null {
  const p = metaOf(row).pendingCheckout as RzpPendingCheckout | undefined;
  return p && p.gateway === 'razorpay' ? p : null;
}

function omitKeys(m: Json, keys: string[]): Json {
  return Object.fromEntries(
    Object.entries(m).filter(([k]) => !keys.includes(k)),
  );
}

function iso(v: unknown): Date | null {
  if (typeof v !== 'string') return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** States after which a Razorpay subscription can't be replaced by a new checkout. */
const COMMITTED = new Set([
  'authenticated',
  'active',
  'pending',
  'halted',
  'paused',
]);

/**
 * New subscribers on Razorpay (billing-razorpay brief §5.1, BE-RZP-05/-06).
 *
 * - Everything sent to Razorpay is server-chosen: the client sends a plan
 *   slug and an interval; the plan id, amounts, `start_at` and notes are
 *   ours (CLAUDE.md money-path rule). Notes carry ids and slugs only, never
 *   PII (Razorpay echoes them); the email and name go in `prefill`.
 * - Under the business lock: a gateway-billed business gets
 *   `ALREADY_SUBSCRIBED`; a checkout in the last 30 minutes for another plan
 *   gets `CHECKOUT_IN_PROGRESS`, the same plan reuses it.
 * - Trial conversion (D5): with ≥ 24 h of trial left the subscription is
 *   created with `start_at` = the trial end, so the owner approves AutoPay
 *   now and is first debited when the trial ends.
 * - The confirm endpoint verifies the Checkout.js signature and records it
 *   for the UX only ("Confirming your payment…"). Billing state changes
 *   only on Razorpay's webhook or our own fetch, so a forged success never
 *   activates anything.
 */
@Injectable()
export class RzpCheckoutService implements OnModuleInit {
  private readonly logger = new Logger(RzpCheckoutService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly plans: PlanService,
    private readonly lifecycle: SubscriptionService,
    private readonly webhooks: RzpBillingWebhookService,
    @Optional()
    @Inject(RZP_BILLING_GATEWAY)
    private readonly gateway?: BillingGatewayV2 | null,
  ) {}

  /** The fake resolves plan amounts from our rows (its memory resets). */
  onModuleInit() {
    if (this.gateway instanceof FakeRazorpayGateway) {
      this.logger.warn(
        'BILLING_GATEWAY=fake: Razorpay is simulated (e2e only)',
      );
      this.gateway.connect(async (planId) => {
        const plan = await this.prisma.subscriptionPlan.findFirst({
          where: {
            OR: [{ rzpPlanIdMonthly: planId }, { rzpPlanIdYearly: planId }],
          },
        });
        if (!plan) return null;
        const yearly = plan.rzpPlanIdYearly === planId;
        return {
          amountPaise: rzpPlanAmountPaiseFor(plan, yearly ? 'year' : 'month'),
          period: yearly ? 'yearly' : 'monthly',
        };
      });
    } else if (this.gateway) {
      this.logger.log(`Razorpay billing on (${this.gateway.mode} mode)`);
    }
  }

  private requireGateway(): BillingGatewayV2 {
    if (!this.gateway) {
      throw new BadRequestException({
        code: 'PLAN_NOT_PURCHASABLE',
        message: 'Online upgrades open soon.',
      });
    }
    return this.gateway;
  }

  private async gatewayCall<T>(what: string, fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      const status = (err as { status?: number })?.status;
      this.logger.error(
        `Razorpay ${what} failed: ${status ?? (err instanceof Error ? err.name : 'error')}`,
      );
      throw new BadGatewayException({
        code: 'BILLING_PROVIDER_ERROR',
        message:
          "The payment provider didn't accept that. Nothing has changed; try again in a minute.",
      });
    }
  }

  private async lockBusiness(tx: Tx, businessId: string) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`billing:${businessId}`}))`;
  }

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

  private async writeMeta(
    tx: Tx,
    rowId: string,
    patch: (m: Json) => Json,
    data: Prisma.SubscriptionUpdateInput = {},
  ) {
    const fresh = await tx.subscription.findUnique({
      where: { id: rowId },
      select: { metadata: true },
    });
    await tx.subscription.update({
      where: { id: rowId },
      data: {
        ...data,
        metadata: patch(metaOf(fresh)) as Prisma.InputJsonValue,
      },
    });
  }

  private session(
    gw: BillingGatewayV2,
    actor: RzpBillingActor,
    plan: SubscriptionPlan,
    p: RzpPendingCheckout,
  ): BusinessCheckoutResponseDto {
    const pricePaise = Math.round(
      Number(p.interval === 'year' ? plan.priceYearly : plan.priceMonthly) *
        100,
    );
    const amountPaise = rzpPlanAmountPaiseFor(plan, p.interval);
    return {
      gateway: gw.kind,
      checkoutUrl: null,
      razorpay: {
        keyId: gw.publicKeyId,
        subscriptionId: p.subscriptionId,
        shortUrl: p.shortUrl,
        prefill: {
          name: actor.name || actor.email.split('@')[0],
          email: actor.email,
        },
        planSlug: plan.slug,
        planName: plan.displayName,
        interval: p.interval,
        pricePaise,
        taxPaise: amountPaise - pricePaise,
        amountPaise,
        firstChargeAt: iso(p.firstChargeAt),
        expiresAt: new Date(p.expiresAt),
        fakeAuthorization:
          gw instanceof FakeRazorpayGateway
            ? gw.fakeAuthorization(p.subscriptionId)
            : null,
      },
    };
  }

  // ── Checkout (§5.1) ────────────────────────────────────────────────────

  async checkout(
    businessId: string,
    actor: RzpBillingActor,
    planSlug: string,
    interval: 'month' | 'year' = 'month',
    now = new Date(),
  ): Promise<BusinessCheckoutResponseDto> {
    const gw = this.requireGateway();
    const plan = await this.plans.getPurchasablePlan(planSlug, {
      interval,
      gateway: 'razorpay',
    });
    const rzpPlanId =
      interval === 'year' ? plan.rzpPlanIdYearly : plan.rzpPlanIdMonthly;
    const cfg = billingConfig().rzp;
    const holdMs = cfg.checkoutExpireMinutes * 60_000;

    // The Razorpay plan must debit what we show (price x 1.18): a plan
    // edited after its Razorpay plan was made would otherwise show one
    // amount and debit another (money-path B4).
    const amountPaise = rzpPlanAmountPaiseFor(plan, interval);
    const rzpPlan = await this.gatewayCall('plan check', () =>
      gw.describePlan(rzpPlanId),
    );
    if (
      !rzpPlan ||
      !rzpPlanMatches(rzpPlan, {
        interval,
        amountPaise,
        currency: plan.currency || 'INR',
      })
    ) {
      this.logger.error(
        `BILLING_NEEDS_ATTENTION plan=${plan.slug} interval=${interval} reason="Razorpay plan ${rzpPlanId} doesn't bill ${amountPaise} paise"`,
      );
      throw new BadRequestException({
        code: 'PLAN_NOT_PURCHASABLE',
        message: `The ${plan.displayName} plan can't be bought online right now. Try again later, or email support.`,
      });
    }

    // Step 1, under the business lock: refuse a paying business, reuse or
    // refuse a checkout in flight, and claim ours.
    const claim: {
      reuse: RzpPendingCheckout | null;
      row: Subscription;
      stale: string | null;
    } = await this.prisma.$transaction(async (tx) => {
      await this.lockBusiness(tx, businessId);
      const row = await this.liveRow(tx, businessId);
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
      // Any row of this business (not just the live one) holding an
      // approved mandate blocks a second one (money-path B3).
      const approved = hasAuthorizedConversion(row)
        ? row
        : ((
            await tx.subscription.findMany({
              where: {
                restaurantId: businessId,
                pendingRzpSubscriptionId: { not: null },
              },
              take: 5,
            })
          ).find((r) => hasAuthorizedConversion(r)) ?? null);
      if (approved) {
        const first = iso(metaOf(approved).rzpFirstChargeAt);
        throw new ConflictException({
          code: 'ALREADY_SUBSCRIBED',
          message: first
            ? `AutoPay is already approved for this business. The plan starts on ${first.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'long' })}.`
            : 'AutoPay is already approved for this business; the plan is being confirmed.',
        });
      }
      const pending =
        pendingOf(row) ??
        (meta.pendingCheckout as
          { at?: string; planSlug?: string } | undefined);
      if (pending?.at && now.getTime() - Date.parse(pending.at) < holdMs) {
        const p = pendingOf(row);
        if (
          p?.subscriptionId &&
          p.planSlug === planSlug &&
          p.interval === interval &&
          !p.confirmedAt
        ) {
          return { reuse: p, row, stale: null };
        }
        throw new ConflictException({
          code: 'CHECKOUT_IN_PROGRESS',
          message:
            'A checkout for this business is already open. Finish it, or try again in 30 minutes.',
        });
      }
      const placeholder = {
        gateway: 'razorpay',
        planSlug,
        interval,
        at: now.toISOString(),
        subscriptionId: null,
        shortUrl: null,
        firstChargeAt: null,
        expiresAt: new Date(now.getTime() + holdMs).toISOString(),
      } satisfies RzpPendingCheckout;
      await tx.subscription.update({
        where: { id: row.id },
        data: {
          metadata: {
            ...meta,
            pendingCheckout: placeholder,
          },
        },
      });
      return { reuse: null, row, stale: row.pendingRzpSubscriptionId };
    });
    if (claim.reuse) return this.session(gw, actor, plan, claim.reuse);
    const row = claim.row;
    const release = () =>
      this.prisma.$transaction((tx) =>
        this.writeMeta(tx, row.id, (m) => omitKeys(m, ['pendingCheckout'])),
      );

    // An older checkout past its hold: replace it only if the owner never
    // approved it (an approval we haven't heard about yet must not be lost).
    if (claim.stale) {
      let previous: GatewaySubscriptionV2 | null;
      try {
        previous = await gw.getSubscription(claim.stale);
      } catch {
        previous = null;
      }
      if (!previous || COMMITTED.has(previous.status)) {
        await release();
        throw new ConflictException({
          code: 'CHECKOUT_IN_PROGRESS',
          message: previous
            ? 'Your last checkout was approved and is being confirmed. This page updates in a minute.'
            : "We couldn't check your last checkout. Try again in a minute.",
        });
      }
    }

    // D5: a checkout during the trial authorises now, charges at trial end.
    const startAt =
      row.status === 'trialing' && row.source === 'trial'
        ? trialConversionStartAt(row.trialEnd, now, cfg.trialStartMinHours)
        : null;
    const expiresAt = new Date(now.getTime() + holdMs);
    let sub: GatewaySubscriptionV2;
    try {
      sub = await this.gatewayCall('subscription create', () =>
        gw.createSubscription({
          planRef: rzpPlanId,
          totalCount:
            interval === 'year' ? cfg.totalCountYearly : cfg.totalCountMonthly,
          startAt,
          expireBy: expiresAt,
          customerNotify: cfg.customerNotify,
          notes: {
            restaurant_id: businessId,
            billing_user_id: actor.id,
            plan_slug: plan.slug,
            plan_version: String(plan.version),
            interval,
            env: currentBillingEnv(),
            kind: 'new',
          },
        }),
      );
    } catch (err) {
      await release();
      throw err;
    }

    const pending: RzpPendingCheckout = {
      gateway: 'razorpay',
      planSlug: plan.slug,
      interval,
      at: now.toISOString(),
      subscriptionId: sub.id,
      shortUrl: sub.shortUrl,
      firstChargeAt: startAt ? startAt.toISOString() : null,
      expiresAt: expiresAt.toISOString(),
    };
    await this.prisma.$transaction(async (tx) => {
      await this.lockBusiness(tx, businessId);
      await this.writeMeta(
        tx,
        row.id,
        (m) => ({
          ...omitKeys(m, ['rzpStatus', 'rzpAuthorizedAt', 'rzpFirstChargeAt']),
          pendingCheckout: pending,
        }),
        { pendingRzpSubscriptionId: sub.id },
      );
      await tx.auditLog.create({
        data: {
          restaurantId: businessId,
          userId: actor.id,
          action: 'billing.checkout_started',
          resource: 'subscription',
          resourceId: null,
          details: {
            planSlug: plan.slug,
            interval,
            gateway: gw.kind,
            futureStart: !!startAt,
          },
        },
      });
    });
    return this.session(gw, actor, plan, pending);
  }

  // ── Confirm (BE-RZP-06) ────────────────────────────────────────────────

  async confirm(
    businessId: string,
    actor: RzpBillingActor,
    dto: CheckoutConfirmDto,
  ): Promise<CheckoutConfirmResponseDto> {
    const gw = this.requireGateway();
    const subId = dto.razorpaySubscriptionId;
    // Scoped to the business the guard verified: another business's
    // subscription id is "not found", never confirmed here.
    const [pendingRow, paidRow] = await Promise.all([
      this.prisma.subscription.findFirst({
        where: { restaurantId: businessId, pendingRzpSubscriptionId: subId },
      }),
      this.prisma.subscription.findFirst({
        where: { restaurantId: businessId, razorpaySubscriptionId: subId },
        select: { id: true },
      }),
    ]);
    if (!pendingRow && !paidRow) {
      throw new NotFoundException({
        code: 'CHECKOUT_NOT_FOUND',
        message: "That checkout isn't one this business started.",
      });
    }
    const ok = gw.verifyCheckoutSignature({
      paymentId: dto.razorpayPaymentId,
      subscriptionId: subId,
      signature: dto.razorpaySignature,
    });
    if (!ok) {
      this.logger.warn(
        `Checkout confirm for ${businessId}: signature rejected`,
      );
      throw new BadRequestException({
        code: 'CHECKOUT_SIGNATURE_INVALID',
        message:
          "We couldn't verify that payment. If money left your account, it will show here once Razorpay confirms it.",
      });
    }
    if (paidRow) return { status: 'active' };

    // UX only: "Confirming your payment…". No billing field changes.
    await this.prisma.$transaction(async (tx) => {
      await this.lockBusiness(tx, businessId);
      await this.writeMeta(tx, pendingRow.id, (m) => {
        const p = (m.pendingCheckout ?? null) as RzpPendingCheckout | null;
        return p && p.subscriptionId === subId
          ? {
              ...m,
              pendingCheckout: { ...p, confirmedAt: new Date().toISOString() },
            }
          : m;
      });
      await tx.auditLog.create({
        data: {
          restaurantId: businessId,
          userId: actor.id,
          action: 'billing.checkout_confirmed',
          resource: 'subscription',
          resourceId: null,
          details: { gateway: gw.kind, verified: true },
        },
      });
    });

    if (gw instanceof FakeRazorpayGateway) {
      // The fake "approves" now and delivers its signed events by HTTP.
      await gw.authorize(subId);
    } else {
      // Our own GET through the webhook pipeline: works even when the
      // webhook is late or can't reach this host.
      await this.webhooks.syncSubscription(subId, dto.razorpayPaymentId);
    }
    return {
      status: metaOf(pendingRow).rzpAuthorizedAt ? 'authorized' : 'confirming',
    };
  }

  // ── State for the billing page ─────────────────────────────────────────

  /** The Razorpay part of the billing state (mandate, checkout in flight). */
  static stateOf(
    row: Subscription | null,
    now: Date,
  ): RazorpayBillingStateDto | null {
    if (!row) return null;
    const meta = metaOf(row);
    const p = pendingOf(row);
    let checkout: RazorpayCheckoutStateDto | null = null;
    if (row.pendingRzpSubscriptionId) {
      const authorized = typeof meta.rzpAuthorizedAt === 'string';
      const fresh =
        !!p && now.getTime() < Date.parse(p.expiresAt) + 15 * 60_000;
      const state = authorized
        ? 'authorized'
        : p?.confirmedAt && fresh
          ? 'confirming'
          : fresh
            ? 'awaiting_payment'
            : null;
      if (state && p) {
        checkout = {
          state,
          planSlug: p.planSlug,
          interval: p.interval,
          firstChargeAt: iso(meta.rzpFirstChargeAt) ?? iso(p.firstChargeAt),
          startedAt: new Date(p.at),
        };
      }
    }
    const billed = row.source === 'razorpay';
    if (!billed && !checkout) return null;
    return {
      mandateMethod: billed ? row.mandateMethod : null,
      mandateMasked: billed ? row.mandateMasked : null,
      nextChargeAt:
        billed &&
        (row.status === 'active' || row.status === 'past_due') &&
        !row.cancelAtPeriodEnd
          ? row.currentPeriodEnd
          : null,
      checkout,
    };
  }
}
