import { Logger } from '@nestjs/common';
import Razorpay from 'razorpay';
import {
  rzpBillingBootProblems,
  rzpBillingConfig,
  rzpPeriodOf,
  toUnix,
  verifyRzpCheckoutSignature,
} from 'src/lib/billing';
import {
  GatewayCallError,
  MANDATE_CAPABILITIES,
  type BillingGatewayV2,
  type CreatePlanInput,
  type CreateSubscriptionInput,
  type GatewayPlanV2,
  type GatewaySubscriptionV2,
  type Page,
} from '../billing-gateway';
import { toPayment, toPlan, toSubscription } from './rzp-entities';

type Json = Record<string, unknown>;

/**
 * The narrow slice of the Razorpay SDK billing uses, typed loosely: the
 * SDK's own request types lag the API (e.g. `expire_by`), and every
 * response goes through `rzp-entities` anyway.
 */
interface RzpSdk {
  subscriptions: {
    create(p: Json): Promise<Json>;
    fetch(id: string): Promise<Json>;
    cancel(id: string, atCycleEnd: boolean): Promise<Json>;
    all(p: Json): Promise<{ items: Json[]; count?: number }>;
  };
  plans: {
    create(p: Json): Promise<Json>;
    fetch(id: string): Promise<Json>;
    all(p: Json): Promise<{ items: Json[]; count?: number }>;
  };
  payments: {
    fetch(id: string): Promise<Json>;
    refund(id: string, p: Json): Promise<Json>;
  };
}

/** The SDK rejects with `{ statusCode, error: { code, description } }`. */
function toCallError(err: unknown): GatewayCallError {
  const e = (err ?? {}) as {
    statusCode?: number;
    error?: { code?: string };
  };
  const status = typeof e.statusCode === 'number' ? e.statusCode : null;
  const code = typeof e.error?.code === 'string' ? e.error.code : null;
  const transient = status === null || status >= 500 || status === 429;
  return new GatewayCallError(status, code, transient);
}

/**
 * Ocopus Labs' own Razorpay account for platform billing (billing-razorpay brief
 * BE-RZP-01, §10 "Separation").
 *
 * - Its own SDK instance from `RZP_BILLING_KEY_ID` / `_SECRET`. It never
 *   reads the tenants' `RAZORPAY_*`, and the tenants' `RazorpayService` has
 *   no way to reach it, or the reverse.
 * - The key/mode guard runs in the constructor: live keys outside
 *   production, or test keys without `RZP_BILLING_ALLOW_TEST_KEYS=true`,
 *   stop the boot. The log names the mode, never the key.
 * - Errors become `GatewayCallError` with Razorpay's status and code only;
 *   descriptions can echo request values, so they are dropped.
 */
export class RazorpayBillingClient implements BillingGatewayV2 {
  readonly kind = 'razorpay' as const;
  readonly capabilities = MANDATE_CAPABILITIES;
  readonly issuesOwnInvoices = true as const;
  readonly mode: 'test' | 'live';
  readonly publicKeyId: string;
  private readonly logger = new Logger(RazorpayBillingClient.name);
  private readonly sdk: RzpSdk;
  private readonly keySecret: string;

  constructor(sdk?: RzpSdk) {
    const problems = rzpBillingBootProblems();
    const cfg = rzpBillingConfig();
    if (problems.length > 0 || !cfg.keyId || !cfg.keySecret || !cfg.mode) {
      throw new Error(
        `Razorpay billing refused to start: ${problems.join('; ') || 'keys missing'}`,
      );
    }
    this.mode = cfg.mode;
    this.publicKeyId = cfg.keyId;
    this.keySecret = cfg.keySecret;
    this.sdk =
      sdk ??
      (new Razorpay({
        key_id: cfg.keyId,
        key_secret: cfg.keySecret,
      }) as unknown as RzpSdk);
    this.logger.log(`Razorpay billing client ready (${this.mode} mode)`);
  }

  private async call<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      throw toCallError(err);
    }
  }

  async createSubscription(
    input: CreateSubscriptionInput,
  ): Promise<GatewaySubscriptionV2> {
    const body: Json = {
      plan_id: input.planRef,
      total_count: input.totalCount,
      quantity: 1,
      customer_notify: input.customerNotify ? 1 : 0,
      notes: input.notes,
    };
    if (input.startAt) body.start_at = toUnix(input.startAt);
    if (input.expireBy) body.expire_by = toUnix(input.expireBy);
    if (input.upfrontPaise && input.upfrontPaise > 0) {
      body.addons = [
        {
          item: {
            name: input.upfrontLabel ?? 'Upfront amount',
            amount: input.upfrontPaise,
            currency: 'INR',
          },
        },
      ];
    }
    return toSubscription(
      await this.call(() => this.sdk.subscriptions.create(body)),
    );
  }

  async cancel(subscriptionId: string, opts: { atCycleEnd: boolean }) {
    return toSubscription(
      await this.call(() =>
        this.sdk.subscriptions.cancel(subscriptionId, opts.atCycleEnd),
      ),
    );
  }

  async getSubscription(subscriptionId: string) {
    return toSubscription(
      await this.call(() => this.sdk.subscriptions.fetch(subscriptionId)),
    );
  }

  async listSubscriptions(cursor: {
    skip: number;
    count: number;
  }): Promise<Page<GatewaySubscriptionV2>> {
    const res = await this.call(() =>
      this.sdk.subscriptions.all({ skip: cursor.skip, count: cursor.count }),
    );
    const items = (res.items ?? []).map(toSubscription);
    return {
      items,
      nextSkip: items.length < cursor.count ? null : cursor.skip + items.length,
    };
  }

  async getPayment(paymentId: string) {
    return toPayment(await this.call(() => this.sdk.payments.fetch(paymentId)));
  }

  async refund(
    paymentId: string,
    amountPaise: number,
    notes: Record<string, string>,
  ) {
    const res = await this.call(() =>
      this.sdk.payments.refund(paymentId, { amount: amountPaise, notes }),
    );
    return {
      refundId: typeof res.id === 'string' ? res.id : '',
      status: typeof res.status === 'string' ? res.status : 'pending',
    };
  }

  async describePlan(planId: string): Promise<GatewayPlanV2 | null> {
    try {
      return toPlan(await this.call(() => this.sdk.plans.fetch(planId)));
    } catch (err) {
      // An unknown id is a 400 BAD_REQUEST_ERROR at Razorpay.
      if (err instanceof GatewayCallError && !err.transient) return null;
      throw err;
    }
  }

  async listPlans(cursor: {
    skip: number;
    count: number;
  }): Promise<Page<GatewayPlanV2>> {
    const res = await this.call(() =>
      this.sdk.plans.all({ skip: cursor.skip, count: cursor.count }),
    );
    const items = (res.items ?? []).map(toPlan);
    return {
      items,
      nextSkip: items.length < cursor.count ? null : cursor.skip + items.length,
    };
  }

  async createPlan(input: CreatePlanInput): Promise<GatewayPlanV2> {
    return toPlan(
      await this.call(() =>
        this.sdk.plans.create({
          period: rzpPeriodOf(input.interval),
          interval: 1,
          item: {
            name: input.name,
            amount: input.amountPaise,
            currency: input.currency,
            ...(input.description ? { description: input.description } : {}),
          },
          notes: input.notes,
        }),
      ),
    );
  }

  verifyCheckoutSignature(input: {
    paymentId: string;
    subscriptionId: string;
    signature: string;
  }): boolean {
    return verifyRzpCheckoutSignature({ ...input, keySecret: this.keySecret });
  }
}
