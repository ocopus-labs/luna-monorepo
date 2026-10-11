import {
  BadRequestException,
  Injectable,
  NotFoundException,
  Inject,
} from '@nestjs/common';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Cache } from 'cache-manager';
import { YEARLY_BILLING_ENABLED } from '@ocopus/domain';
import { billingConfig } from 'src/lib/billing';
import { PrismaService } from '../prisma/prisma.service';

const PLANS_CACHE_TTL = 5 * 60 * 1000; // 5 minutes

@Injectable()
export class PlanService {
  constructor(
    private prisma: PrismaService,
    @Inject(CACHE_MANAGER) private cache: Cache,
  ) {}

  /**
   * Get all public subscription plans (cached)
   */
  async getAllPublicPlans() {
    const cached = await this.cache.get('plans:public');
    if (cached) return cached;

    const plans = await this.prisma.subscriptionPlan.findMany({
      where: {
        isPublic: true,
        status: 'active',
      },
      orderBy: { sortOrder: 'asc' },
    });

    await this.cache.set('plans:public', plans, PLANS_CACHE_TTL);
    return plans;
  }

  /**
   * Get all plans (including non-public, cached)
   */
  async getAllPlans() {
    const cached = await this.cache.get('plans:all');
    if (cached) return cached;

    const plans = await this.prisma.subscriptionPlan.findMany({
      where: { status: 'active' },
      orderBy: { sortOrder: 'asc' },
    });

    await this.cache.set('plans:all', plans, PLANS_CACHE_TTL);
    return plans;
  }

  /**
   * Get plan by slug
   */
  async getPlanBySlug(slug: string) {
    const plan = await this.prisma.subscriptionPlan.findUnique({
      where: { slug },
    });

    if (!plan) {
      throw new NotFoundException(`Plan '${slug}' not found`);
    }

    return plan;
  }

  /**
   * A plan an owner may buy: public, active, priced, with a payment product
   * on the gateway that takes new checkouts: a Razorpay plan id for the
   * interval (`BILLING_GATEWAY=razorpay|fake`), else a Dodo product.
   * Archived and private plans used to be purchasable by slug (BE-PA-26).
   * Yearly is refused while `YEARLY_BILLING_ENABLED` is off.
   */
  async getPurchasablePlan(
    slug: string,
    opts: { interval?: 'month' | 'year'; gateway?: 'dodo' | 'razorpay' } = {},
  ) {
    const interval = opts.interval ?? 'month';
    const gateway =
      opts.gateway ?? (billingConfig().razorpayCheckout ? 'razorpay' : 'dodo');
    const plan = await this.prisma.subscriptionPlan.findUnique({
      where: { slug },
    });
    const product =
      gateway === 'razorpay'
        ? interval === 'year'
          ? plan?.rzpPlanIdYearly
          : plan?.rzpPlanIdMonthly
        : interval === 'month'
          ? plan?.dodoProductId
          : null;
    if (
      !plan ||
      plan.status !== 'active' ||
      !plan.isPublic ||
      !product ||
      plan.slug === 'free' ||
      (interval === 'year' &&
        (!YEARLY_BILLING_ENABLED || !(Number(plan.priceYearly) > 0))) ||
      // No self-serve price (Enterprise: contact us).
      !(Number(plan.priceMonthly) > 0)
    ) {
      throw new BadRequestException({
        code: 'PLAN_NOT_PURCHASABLE',
        message: `The plan '${slug}' can't be bought online yet.`,
      });
    }
    return plan;
  }

  /** After the Razorpay plan sync: the public list shows what's on sale. */
  async invalidatePlanCache() {
    await Promise.all([
      this.cache.del('plans:public'),
      this.cache.del('plans:all'),
    ]);
  }

  /**
   * A plan an admin may move a paid subscription to (§4 step 15): active,
   * with a Dodo product, not Free. Unlike the owner's, it may be private: a
   * superseded version's subscribers are moved to the new one this way
   * (D22), and Enterprise is often private.
   */
  async getAdminTargetPlan(slug: string) {
    const plan = await this.prisma.subscriptionPlan.findUnique({
      where: { slug },
    });
    if (
      !plan ||
      plan.status !== 'active' ||
      !plan.dodoProductId ||
      plan.slug === 'free'
    ) {
      throw new BadRequestException({
        code: 'PLAN_NOT_PURCHASABLE',
        message: `The plan '${slug}' can't be billed: it's archived, Free, or has no payment product.`,
      });
    }
    return plan;
  }

  /**
   * Get plan by ID
   */
  async getPlanById(id: string) {
    const plan = await this.prisma.subscriptionPlan.findUnique({
      where: { id },
    });

    if (!plan) {
      throw new NotFoundException(`Plan not found`);
    }

    return plan;
  }

  /**
   * Get plan by Dodo product ID
   */
  async getPlanByDodoProductId(dodoProductId: string) {
    return this.prisma.subscriptionPlan.findUnique({
      where: { dodoProductId },
    });
  }

  /**
   * Get the free plan
   */
  async getFreePlan() {
    return this.getPlanBySlug('free');
  }

  /**
   * Compare two plans and return the differences
   */
  async comparePlans(currentPlanId: string, newPlanId: string) {
    const [currentPlan, newPlan] = await Promise.all([
      this.getPlanById(currentPlanId),
      this.getPlanById(newPlanId),
    ]);

    const isUpgrade = newPlan.sortOrder > currentPlan.sortOrder;

    return {
      currentPlan,
      newPlan,
      isUpgrade,
      priceDifference:
        Number(newPlan.priceMonthly) - Number(currentPlan.priceMonthly),
    };
  }
}
