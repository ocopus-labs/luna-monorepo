import { BadRequestException, ConflictException } from '@nestjs/common';
import { Prisma, type SubscriptionPlan } from '@prisma/client';
import { billingConfig } from 'src/lib/billing';
import type { BillingGateway } from 'src/modules/subscription';
import type { CreatePlanDto } from './dto/create-plan.dto';
import type { UpdatePlanDto } from './dto/update-plan.dto';

/** What Dodo reports about a product id. */
export type DodoProductInfo = NonNullable<
  Awaited<ReturnType<BillingGateway['describeProduct']>>
>;

/** The monthly price and currency a plan's Dodo product must match. */
export interface ExpectedProduct {
  priceMonthly: number;
  currency: string;
}

/** The fields a new plan version may change (D22). */
export interface PlanVersionInput {
  priceMonthly?: number;
  dodoProductId: string;
  maxTeamMembers?: number;
  maxOrdersPerMonth?: number;
  maxDevices?: number;
  displayName?: string;
  reason: string;
}

/** Plan fields frozen while a plan has live or scheduled subscribers (D22). */
export const FROZEN_PLAN_FIELDS = [
  'slug',
  'priceMonthly',
  'priceYearly',
  'currency',
  'dodoProductId',
  'maxTeamMembers',
  'maxOrdersPerMonth',
  // Pricing v3: devices are a limit like seats and bills (D22).
  'maxDevices',
] as const;

/** Every column an admin plan edit can write (the DTO's fields). */
const PLAN_UPDATE_KEYS = [
  'name',
  'slug',
  'displayName',
  'description',
  'priceMonthly',
  'priceYearly',
  'currency',
  'maxDevices',
  'campaignEmailsPerPeriod',
  'includedCreditsPaise',
  'maxTeamMembers',
  'maxOrdersPerMonth',
  'aiMessagesPerPeriod',
  'aiTrialMessages',
  'features',
  'dodoProductId',
  'isPublic',
  'sortOrder',
] as const satisfies ReadonlyArray<keyof UpdatePlanDto>;

/** Plan subscriber counts on a plan row. */
export const PLAN_COUNT_INCLUDE = {
  _count: {
    select: { subscriptions: true },
  },
} as const;

/** `value ?? fallback`. */
function orElse<T>(value: T | null | undefined, fallback: T): T {
  return value ?? fallback;
}

/** `value || fallback`: an empty string counts as unset too. */
function orIfEmpty<T, F>(value: T | null | undefined, fallback: F): T | F {
  return value || fallback;
}

function hasToFixed(v: unknown): v is { toFixed(n: number): string } {
  return typeof v === 'object' && 'toFixed' in (v as object);
}

/** A plan value compared by value: decimals and numbers to 2 places. */
function normPlanValue(v: unknown): unknown {
  if (v === null || v === undefined) return null;
  if (hasToFixed(v)) return Number(v.toFixed(2));
  if (typeof v === 'number') return Number(v.toFixed(2));
  return v;
}

function planFieldChanged(
  existing: Record<string, unknown>,
  next: unknown,
  key: string,
): boolean {
  if (next === undefined) return false;
  if (typeof next === 'object' && next !== null) {
    return JSON.stringify(next) !== JSON.stringify(existing[key]);
  }
  return normPlanValue(next) !== normPlanValue(existing[key]);
}

/** Fields of `dto` whose value differs from the stored plan. */
export function changedPlanFields(
  existing: Record<string, unknown>,
  dto: Record<string, unknown>,
): string[] {
  return Object.keys(dto).filter((k) => planFieldChanged(existing, dto[k], k));
}

/** `PLAN_FROZEN` when a plan with subscribers would change a frozen field. */
export function assertNotFrozen(changed: string[], subscribers: number) {
  const frozen = changed.filter((f) =>
    (FROZEN_PLAN_FIELDS as readonly string[]).includes(f),
  );
  if (subscribers > 0 && frozen.length > 0) {
    throw new ConflictException({
      code: 'PLAN_FROZEN',
      message:
        'People are on this plan, so its price, product and limits are frozen. Create a new version instead.',
      details: { fields: frozen, subscribers },
    });
  }
}

/**
 * BE-PA-37: the yearly price is display-only until yearly ships (D10), but
 * it must still be sane, so it can't drift into nonsense before then:
 * above zero and at most twelve monthly prices (a yearly plan is a
 * discount, never a surcharge). Free has no yearly price.
 */
export function assertYearlyPrice(
  monthly: number,
  yearly: number | null | undefined,
) {
  if (yearly === null || yearly === undefined) return;
  if (!(yearly > 0) || yearly > Math.round(monthly * 12 * 100) / 100) {
    throw new BadRequestException({
      code: 'PLAN_YEARLY_PRICE_INVALID',
      message:
        monthly > 0
          ? `A yearly price must be above zero and at most ${(monthly * 12).toFixed(2)} (twelve months).`
          : 'A plan with no monthly price can’t have a yearly price.',
      details: { field: 'priceYearly' },
    });
  }
}

/** The monthly price after an edit (the stored one when the edit omits it). */
export function nextMonthlyPrice(
  dto: UpdatePlanDto,
  existing: SubscriptionPlan,
): number {
  return dto.priceMonthly ?? Number(existing.priceMonthly);
}

/** The yearly price after an edit (the stored one when the edit omits it). */
export function nextYearlyPrice(
  dto: UpdatePlanDto,
  existing: SubscriptionPlan,
): number | null | undefined {
  if (dto.priceYearly !== undefined) return dto.priceYearly;
  return existing.priceYearly == null ? null : Number(existing.priceYearly);
}

/** The Dodo product after an edit (the stored one when the edit omits it). */
export function nextProductId(
  dto: UpdatePlanDto,
  existing: SubscriptionPlan,
): string | null | undefined {
  return dto.dodoProductId !== undefined
    ? dto.dodoProductId
    : existing.dodoProductId;
}

export function changesPrice(changed: string[]): boolean {
  return changed.includes('priceYearly') || changed.includes('priceMonthly');
}

/** A product, price or currency change re-checks the product at Dodo. */
export function needsProductCheck(changed: string[]): boolean {
  return ['dodoProductId', 'priceMonthly', 'currency'].some((f) =>
    changed.includes(f),
  );
}

/** A name or slug the edit actually changes. */
export function renamed(
  next: string | undefined,
  current: string,
): next is string {
  return !!next && next !== current;
}

/** The currency of a new plan (`INR` when the request leaves it empty). */
export function planCurrency(dto: CreatePlanDto): string {
  return dto.currency || 'INR';
}

/** The row of a new plan, with the create defaults. */
export function newPlanData(dto: CreatePlanDto) {
  return {
    name: dto.name,
    slug: dto.slug,
    displayName: dto.displayName,
    description: orIfEmpty(dto.description, null),
    priceMonthly: dto.priceMonthly,
    priceYearly: orElse<number | null>(dto.priceYearly, null),
    currency: planCurrency(dto),
    maxTeamMembers: dto.maxTeamMembers,
    maxOrdersPerMonth: dto.maxOrdersPerMonth,
    maxDevices: orElse(dto.maxDevices, -1),
    campaignEmailsPerPeriod: orElse(dto.campaignEmailsPerPeriod, 0),
    includedCreditsPaise: orElse(dto.includedCreditsPaise, 0),
    aiMessagesPerPeriod: orElse(dto.aiMessagesPerPeriod, 0),
    aiTrialMessages: orElse(dto.aiTrialMessages, 0),
    features: orElse<Record<string, boolean>>(dto.features, {}),
    dodoProductId: orIfEmpty(dto.dodoProductId, null),
    isPublic: orElse(dto.isPublic, true),
    sortOrder: orElse(dto.sortOrder, 0),
  };
}

/** The columns an edit writes: every DTO field that is set. */
export function planUpdateData(
  dto: UpdatePlanDto,
): Prisma.SubscriptionPlanUpdateInput {
  const data: Record<string, unknown> = {};
  for (const key of PLAN_UPDATE_KEYS) {
    if (dto[key] !== undefined) data[key] = dto[key];
  }
  return data as Prisma.SubscriptionPlanUpdateInput;
}

/** The DTO fields an edit sets (the audit's `updatedFields`). */
export function definedKeys(dto: object): string[] {
  return Object.keys(dto).filter(
    (k) => (dto as Record<string, unknown>)[k] !== undefined,
  );
}

/** A plan's limits and listing, as the plan audit rows record them. */
function planLimits(plan: SubscriptionPlan) {
  return {
    maxTeamMembers: plan.maxTeamMembers,
    maxOrdersPerMonth: plan.maxOrdersPerMonth,
    maxDevices: plan.maxDevices,
    campaignEmailsPerPeriod: plan.campaignEmailsPerPeriod,
    includedCreditsPaise: plan.includedCreditsPaise,
    aiMessagesPerPeriod: plan.aiMessagesPerPeriod,
    aiTrialMessages: plan.aiTrialMessages,
    isPublic: plan.isPublic,
  };
}

/** `after` of the `admin.plan.create` audit row. */
export function planCreateAudit(plan: SubscriptionPlan) {
  return {
    slug: plan.slug,
    priceMonthly: plan.priceMonthly.toFixed(2),
    currency: plan.currency,
    ...planLimits(plan),
  };
}

/** `before`/`after` of the `admin.plan.update` audit row. */
export function planUpdateAudit(plan: SubscriptionPlan) {
  return {
    slug: plan.slug,
    priceMonthly: plan.priceMonthly.toFixed(2),
    currency: plan.currency,
    dodoProductId: plan.dodoProductId ?? null,
    ...planLimits(plan),
  };
}

/** Free and the trial plan can't be archived. */
export function isProtectedPlan(slug: string): boolean {
  return slug === 'free' || slug === billingConfig().trialPlanSlug;
}

export function protectedPlanMessage(slug: string): string {
  return slug === 'free'
    ? 'The Free plan can’t be archived.'
    : 'The trial plan can’t be archived while trials start on it.';
}

type ProductMismatch = 'recurring' | 'interval' | 'currency' | 'price';

function currencyDiffers(
  info: DodoProductInfo,
  expected: ExpectedProduct,
): boolean {
  return (
    !!info.currency &&
    info.currency.toUpperCase() !== expected.currency.toUpperCase()
  );
}

function priceDiffers(info: DodoProductInfo, want: number): boolean {
  return info.pricePaise !== null && info.pricePaise !== want;
}

/**
 * What Dodo charges must be what the plan shows: a recurring product, in the
 * plan's currency, at the plan's monthly price (paise). The plan's product
 * is its monthly product (D10): a yearly, quarterly or weekly product (Dodo
 * interval other than one month, or none reported) would bill a different
 * amount than MRR assumes.
 */
function productMismatch(
  info: DodoProductInfo,
  expected: ExpectedProduct,
  want: number,
): ProductMismatch | null {
  if (!info.recurring) return 'recurring';
  if (info.interval !== 'month') return 'interval';
  if (currencyDiffers(info, expected)) return 'currency';
  if (priceDiffers(info, want)) return 'price';
  return null;
}

const MISMATCH_MESSAGES: Record<
  ProductMismatch,
  (info: DodoProductInfo, expected: ExpectedProduct, want: number) => string
> = {
  recurring: () => 'That Dodo product is not a subscription product.',
  interval: () =>
    'That Dodo product doesn’t bill once a month. A plan’s product must bill monthly; yearly isn’t sold yet.',
  currency: (info, expected) =>
    `That Dodo product is priced in ${info.currency}, not ${expected.currency}.`,
  price: (info, _expected, want) =>
    `That Dodo product charges ${(info.pricePaise! / 100).toFixed(2)} a month, not ${(want / 100).toFixed(2)}. Make them match.`,
};

/** `PLAN_PRODUCT_INVALID` unless Dodo bills what the plan shows. */
export function assertProductMatches(
  info: DodoProductInfo,
  expected: ExpectedProduct,
) {
  const want = Math.round(expected.priceMonthly * 100);
  const mismatch = productMismatch(info, expected, want);
  if (mismatch) {
    throw new BadRequestException({
      code: 'PLAN_PRODUCT_INVALID',
      message: MISMATCH_MESSAGES[mismatch](info, expected, want),
      details: { field: 'dodoProductId', mismatch },
    });
  }
}

/**
 * The old yearly price carries over only while it still fits the new
 * monthly price (BE-PA-37); otherwise the version starts without one
 * (yearly isn't sold yet, D10) rather than blocking a field the version
 * form doesn't edit.
 */
export function versionKeepsYearly(
  current: SubscriptionPlan,
  nextMonthly: number,
): boolean {
  const oldYearly =
    current.priceYearly == null ? null : Number(current.priceYearly);
  return (
    oldYearly !== null &&
    oldYearly > 0 &&
    oldYearly <= Math.round(nextMonthly * 12 * 100) / 100
  );
}

/** A version's slug and name: `<base>-v<n>` and `<BASE>_V<n>`. */
export function versionNaming(current: SubscriptionPlan) {
  return {
    baseSlug: current.slug.replace(/-v\d+$/, ''),
    baseName: current.name.replace(/_V\d+$/, ''),
  };
}

/** The row of a new plan version: the old plan with the changes applied. */
export function planVersionData(
  current: SubscriptionPlan,
  dto: PlanVersionInput,
  version: number,
  keepYearly: boolean,
) {
  const { baseSlug, baseName } = versionNaming(current);
  return {
    name: `${baseName}_V${version}`,
    slug: `${baseSlug}-v${version}`,
    displayName: orElse(dto.displayName, current.displayName),
    description: current.description,
    priceMonthly: orElse<number | Prisma.Decimal>(
      dto.priceMonthly,
      current.priceMonthly,
    ),
    // Yearly is hidden at launch (D10); the value carries over.
    priceYearly: keepYearly ? current.priceYearly : null,
    currency: current.currency,
    maxTeamMembers: orElse(dto.maxTeamMembers, current.maxTeamMembers),
    maxOrdersPerMonth: orElse(dto.maxOrdersPerMonth, current.maxOrdersPerMonth),
    maxDevices: orElse(dto.maxDevices, current.maxDevices),
    campaignEmailsPerPeriod: current.campaignEmailsPerPeriod,
    includedCreditsPaise: current.includedCreditsPaise,
    aiMessagesPerPeriod: current.aiMessagesPerPeriod,
    aiTrialMessages: current.aiTrialMessages,
    features: current.features as Prisma.InputJsonValue,
    dodoProductId: dto.dodoProductId,
    isPublic: current.isPublic,
    sortOrder: current.sortOrder,
    status: 'active',
    version,
    supersedesPlanId: current.id,
  };
}

function versionAuditFields(plan: SubscriptionPlan) {
  return {
    priceMonthly: plan.priceMonthly.toFixed(2),
    dodoProductId: plan.dodoProductId ?? null,
    maxTeamMembers: plan.maxTeamMembers,
    maxOrdersPerMonth: plan.maxOrdersPerMonth,
    maxDevices: plan.maxDevices,
  };
}

/** `before`/`after` of the `admin.plan.version_create` audit row. */
export function planVersionAudit(
  current: SubscriptionPlan,
  plan: SubscriptionPlan,
  version: number,
) {
  return {
    before: {
      planId: current.id,
      slug: current.slug,
      ...versionAuditFields(current),
    },
    after: {
      slug: plan.slug,
      version,
      ...versionAuditFields(plan),
    },
  };
}
